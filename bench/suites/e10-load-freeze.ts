// E10, the first-load freeze: the browser stops drawing for a few seconds
// when a model first loads (WebLLM issue #694). This loads each model while
// the page watches its own frames, and splits the stalls by load step:
// moving the weights to the GPU, compiling the GPU programs, and the first
// and second replies. Each model loads several times in each compile mode:
// WebLLM's own (every program at once), one at a time, and one at a time
// with a pause after each (see lib/pipelines.ts), to see whether pacing the
// compiles shortens the freeze. With "compile ahead" on, each load also
// compiles, with the asynchronous call, the programs an earlier run's first
// reply compiled synchronously, to see whether that removes the first-reply
// freeze after a browser restart.

import shared from "../../models/models.json";
import { SCREENS } from "../lib/fixtures";
import type { FrameWatch } from "../lib/frames";
import { watchFrames } from "../lib/frames";
import type { BenchModel } from "../lib/models";
import { epochNow, type Pacing } from "../lib/pipelines";
import { translatePlain } from "../lib/prompts";
import type { RunContext } from "./context";
import { median, preferredVariant, request, unload, usable } from "./context";

const MODES: Record<string, Pacing | undefined> = {
  stock: undefined,
  oneAtATime: { concurrency: 1, pauseMs: 0 },
  paced: { concurrency: 1, pauseMs: 50 },
};

/** Two short translations, of different paragraphs so the second can't reuse the first's prompt. */
const [first, second] = (SCREENS[0]?.paragraphs ?? []).map((text) => request(translatePlain(text, "eng", "fra"), 48));

/** Quiet time before each load: lets the unload settle, and measures the page's normal frames. */
const SETTLE_MS = 1500;
const BASELINE_MS = 1000;

async function loadOnce(
  ctx: RunContext,
  watch: FrameWatch,
  model: BenchModel,
  mode: string,
  ahead: boolean,
  preloadAll: boolean,
) {
  await unload(ctx, ctx.offscreen, model);
  await ctx.sleep(SETTLE_MS, "Settling");
  const baselineFrom = epochNow();
  await ctx.sleep(BASELINE_MS, "Measuring idle frames");
  const baseline = watch.summarize(baselineFrom, epochNow());

  ctx.status(`Loading ${model.label} (${mode})`);
  const load = await ctx.offscreen.request(
    {
      type: "load",
      modelId: model.id,
      contextWindowSize: shared.contextWindow,
      pacing: MODES[mode],
      compileAhead: ahead,
      preloadAll,
    },
    ctx.status,
  );
  const { startedAt, pipelines } = load;
  // Compiling ahead comes at the end of the load; its own window is `ahead`, and the load before it is the rest.
  const endedAt = load.ahead?.startedAt ?? load.endedAt;
  const compileFrom = pipelines.firstAsyncAt ?? endedAt;
  const compileTo = pipelines.lastAsyncDoneAt ?? endedAt;

  const loadSummary = watch.summarize(startedAt, endedAt);
  ctx.log(
    `${model.label}, ${mode}: loaded in ${Math.round(load.ms)} ms, ${loadSummary.stalledMs} ms stalled ` +
      `(longest ${loadSummary.longestGapMs} ms), ${pipelines.async} GPU programs in ${Math.round(compileTo - compileFrom)} ms.`,
  );
  const aheadSummary = load.ahead ? watch.summarize(load.ahead.startedAt, load.ahead.endedAt) : undefined;
  if (load.ahead && aheadSummary)
    ctx.log(
      `Compiled ${load.ahead.compiled} of ${load.ahead.saved} saved programs ahead in ${aheadSummary.ms} ms, ${aheadSummary.stalledMs} ms stalled.`,
    );

  // A reply that fails (the GPU lost, say) is recorded, and the next load starts on a fresh device.
  const reply = async (message: typeof first, label: string) => {
    if (!message) throw new Error("No fixture paragraph for the replies");
    ctx.status(label);
    const from = epochNow();
    try {
      const result = await ctx.offscreen.request(message);
      return {
        ...watch.summarize(from, epochNow()),
        ttftMs: result.ttftMs,
        promptTokens: result.promptTokens,
        newPipelines: result.pipelines.async + result.pipelines.sync,
      };
    } catch (error) {
      ctx.warn(`${model.label}, ${mode}: ${label.toLowerCase()} failed: ${error}`);
      return { ...watch.summarize(from, epochNow()), error: String(error) };
    }
  };
  const reply1 = await reply(first, "First reply");
  const reply2 = "error" in reply1 ? null : await reply(second, "Second reply");

  return {
    mode,
    baselineFrameMs: baseline.frames > 1 ? Math.round((baseline.ms / baseline.frames) * 10) / 10 : null,
    baselineStalledMs: baseline.stalledMs,
    loadMs: Math.round(load.ms),
    pipelines: { async: pipelines.async, sync: pipelines.sync, compileMs: Math.round(compileTo - compileFrom) },
    load: loadSummary,
    ahead: load.ahead ? { ...load.ahead, ...aheadSummary } : undefined,
    weights: watch.summarize(startedAt, compileFrom),
    compile: watch.summarize(compileFrom, compileTo),
    afterCompile: watch.summarize(compileTo, endedAt),
    reply1,
    reply2,
  };
}

type Run = Awaited<ReturnType<typeof loadOnce>> & { round: number };

/** Medians per mode of the numbers that answer the question: how long the screen stalled, and the longest stall. */
function summarizeModes(runs: Run[]) {
  const pick = (list: Run[], get: (run: Run) => number) => median(list.map(get));
  return Object.fromEntries(
    Object.keys(MODES).map((mode) => {
      const list = runs.filter((r) => r.mode === mode);
      return [
        mode,
        {
          runs: list.length,
          loadMs: pick(list, (r) => r.loadMs),
          loadStalledMs: pick(list, (r) => r.load.stalledMs),
          loadLongestGapMs: pick(list, (r) => r.load.longestGapMs),
          weightsStalledMs: pick(list, (r) => r.weights.stalledMs),
          compileStalledMs: pick(list, (r) => r.compile.stalledMs),
          reply1StalledMs: pick(list, (r) => r.reply1.stalledMs),
          reply1LongestGapMs: pick(list, (r) => r.reply1.longestGapMs),
          reply2StalledMs: pick(list, (r) => r.reply2?.stalledMs ?? Number.NaN),
        },
      ];
    }),
  );
}

export async function runLoadFreeze(ctx: RunContext) {
  const rounds = Number(ctx.options.e10Rounds ?? 3);
  const families = ["Qwen3.5-2B", ...(ctx.options.e10Small ? ["Qwen3.5-0.8B"] : [])];
  const ahead = Boolean(ctx.options.e10Ahead);
  const preloadAll = Boolean(ctx.options.e10PreloadAll);
  if (document.visibilityState !== "visible") throw new Error("Keep this tab in front while E10 runs");
  const watch = watchFrames();
  const models: Record<string, unknown> = {};
  try {
    for (const family of families) {
      const model = usable(ctx, preferredVariant(ctx, family), family);
      if (!model) continue;
      const runs: Run[] = [];
      try {
        // Each round starts one mode later, so over three rounds every mode runs first, second and
        // third once, and a cache warming up over the run doesn't favour one mode.
        const modes = Object.keys(MODES);
        for (let round = 1; round <= rounds; round++) {
          const shift = (round - 1) % modes.length;
          for (const mode of [...modes.slice(shift), ...modes.slice(0, shift)]) {
            const run = await loadOnce(ctx, watch, model, mode, ahead, preloadAll);
            const firstWord =
              "ttftMs" in run.reply1 ? `, first word after ${Math.round(run.reply1.ttftMs ?? 0)} ms` : "";
            ctx.log(
              `Round ${round}: first reply ${run.reply1.stalledMs} ms stalled${firstWord}, second ${run.reply2?.stalledMs ?? "not run"}.`,
            );
            runs.push({ round, ...run });
          }
        }
        models[model.id] = { modes: summarizeModes(runs), runs };
      } catch (error) {
        ctx.log(`${model.label} failed: ${error}`);
        models[model.id] = { error: String(error), runs };
      } finally {
        await unload(ctx, ctx.offscreen, model);
      }
    }
  } finally {
    watch.stop();
  }
  // A hidden page draws nothing, so its gaps aren't stalls.
  if (watch.wasHidden())
    ctx.warn("The page was hidden during the run, so some stalls may be the tab being in the background.");
  return {
    host: "offscreen",
    contextWindow: shared.contextWindow,
    rounds,
    compileAhead: ahead,
    preloadAll,
    modes: Object.fromEntries(Object.entries(MODES).map(([mode, pacing]) => [mode, pacing ?? "all at once"])),
    models,
  };
}
