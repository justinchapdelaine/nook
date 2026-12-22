// E12, grouping tabs by similarity: an embedding model (Harrier 0.6B) finds which tabs go
// together, code makes the groups, and the chat model only names them. Scored on E8's five windows
// and on six written later, next to Nook's own grouping prompt on the same six. A second button
// tries it on the browser's open tabs; those results are shown on the page and never saved.
import shared from "../../models/models.json";
import type { Linkage } from "../lib/cluster";
import { cosineDistances } from "../lib/cluster";
import type { TestWindow, WindowTab } from "../lib/fixtures";
import { NEW_WINDOWS, WINDOWS } from "../lib/fixtures";
import type { Partition, Variant } from "../lib/grouping-quality";
import { groupWindow, keyPartition, pairScore, scoreVariant, VARIANTS } from "../lib/grouping-quality";
import { harrierBuild } from "../lib/harrier";
import type { BenchModel } from "../lib/models";
import type { Grouping } from "../lib/similarity-groups";
import {
  maxTokensForNaming,
  namingPrompt,
  namingSchema,
  parseNames,
  similarityGroups,
  tabTexts,
} from "../lib/similarity-groups";
import type { RunContext } from "./context";
import { clip, mean, median, preferredVariant, request, usable, withModel } from "./context";

/** Picked on E8's windows with the original model's compressed weights, before the new windows were scored. */
const PICKED: Grouping = { linkage: "average", cutoff: 0.24 };
const LINKAGES: Linkage[] = ["average", "complete"];
const CUTOFFS = [0.18, 0.2, 0.22, 0.24, 0.26, 0.28, 0.3];
const CHAT_FAMILIES = ["Qwen3.5-2B", "Qwen3.5-4B"];

const shipped = VARIANTS[0] as Variant;

type NamedGroup = { name: string; tabs: number[] };

/** Loads Harrier, runs `body`, then unloads it and drops WebLLM's stored copy of its files. */
async function withHarrier<T>(ctx: RunContext, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } finally {
    // A failed clean-up must not replace the results (or the error) of the run.
    try {
      await ctx.offscreen.request({ type: "embedderUnload", forget: true });
    } catch (error) {
      ctx.warn(`Unloading Harrier failed (${error}); its GPU memory may still be in use.`);
    }
  }
}

async function embed(ctx: RunContext, tabs: readonly WindowTab[]) {
  const { vectors, tokens, ms } = await ctx.offscreen.request({ type: "embed", texts: tabTexts(tabs) });
  const start = performance.now();
  const distances = cosineDistances(vectors);
  const groups = similarityGroups(distances, PICKED);
  return { distances, groups, tokens, ms, groupingMs: performance.now() - start };
}

/** Asks the loaded chat model for the names of `groups`. */
async function nameGroups(ctx: RunContext, tabs: readonly WindowTab[], groups: Partition) {
  const titles = groups.map((group) => group.map((i) => tabs[i]?.title ?? ""));
  const reply = await ctx.offscreen.request(
    request(namingPrompt(titles), maxTokensForNaming(groups.length), { jsonSchema: namingSchema(groups.length) }),
  );
  return { names: parseNames(reply.text, groups.length), ms: reply.totalMs, reply: reply.text };
}

const generate =
  (ctx: RunContext): Parameters<typeof scoreVariant>[2] =>
  ({ messages, jsonSchema, maxTokens }) =>
    ctx.offscreen.request(request(messages, maxTokens, { jsonSchema }));

const chatModels = (ctx: RunContext): BenchModel[] =>
  CHAT_FAMILIES.flatMap((family) => usable(ctx, preferredVariant(ctx, family), family) ?? []);

/** Why Harrier can't run here, or null when it can. */
async function harrierProblem(ctx: RunContext): Promise<string | null> {
  const build = await harrierBuild();
  if (!build) return "this bench package was built without the Harrier model";
  if (build.needsF16 && !ctx.shaderF16)
    return `this GPU has no shader-f16, which its ${build.quantization} build needs`;
  return null;
}

/** Mean pair F1 over `windows` for one way of grouping. */
const meanF1 = (windows: readonly TestWindow[], distances: Map<string, number[][]>, grouping: Grouping) =>
  mean(
    windows.map((w) => pairScore(similarityGroups(distances.get(w.id) as number[][], grouping), keyPartition(w)).f1),
  );

async function scoreHarrier(ctx: RunContext) {
  return withHarrier(ctx, async () => {
    ctx.log("Loading Harrier 0.6B from the package…");
    const first = await ctx.offscreen.request({ type: "embedderLoad" }, ctx.status);
    // The first load also copies the files out of the package; the second is what a user would wait for.
    const again = await ctx.offscreen.request({ type: "embedderLoad" }, ctx.status);
    ctx.log(`Loaded in ${(first.ms / 1000).toFixed(1)} s, then again in ${(again.ms / 1000).toFixed(1)} s.`);
    const vramGB = await ctx.askVram("Harrier 0.6B loaded");
    const distances = new Map<string, number[][]>();
    const groups = new Map<string, Partition>();
    const windows: Record<string, unknown> = {};
    const times: number[] = [];
    for (const window of [...WINDOWS, ...NEW_WINDOWS]) {
      ctx.status(`Harrier: ${window.id}`);
      const result = await embed(ctx, window.tabs);
      distances.set(window.id, result.distances);
      groups.set(window.id, result.groups);
      times.push(result.ms + result.groupingMs);
      const { f1, precision, recall } = pairScore(result.groups, keyPartition(window));
      windows[window.id] = {
        ...{ f1, precision, recall, ms: result.ms, groupingMs: result.groupingMs, tokens: result.tokens },
        groups: result.groups.map((group) => group.map((i) => i + 1).join(" ")),
      };
    }
    const vramAfterGB = await ctx.askVram("Harrier 0.6B after grouping");
    const f1 = {
      e8Windows: meanF1(WINDOWS, distances, PICKED),
      newWindows: meanF1(NEW_WINDOWS, distances, PICKED),
    };
    ctx.log(
      `Harrier: pair F1 ${f1.e8Windows?.toFixed(2)} on E8's windows, ${f1.newWindows?.toFixed(2)} on the new ones.`,
    );
    return {
      groups,
      report: {
        build: await harrierBuild(),
        firstLoadMs: first.ms,
        loadMs: again.ms,
        vramGB,
        vramAfterGB,
        picked: PICKED,
        f1,
        medianMs: median(times),
        // [E8's windows, the new ones] at each cutoff, to see how much the picked one matters.
        otherSettings: Object.fromEntries(
          LINKAGES.map((linkage) => [
            linkage,
            Object.fromEntries(
              CUTOFFS.map((cutoff) => [
                cutoff,
                [WINDOWS, NEW_WINDOWS].map((set) => meanF1(set, distances, { linkage, cutoff })),
              ]),
            ),
          ]),
        ),
        windows,
      },
    };
  });
}

export async function runSimilarity(ctx: RunContext) {
  const problem = await harrierProblem(ctx);
  if (problem) ctx.log(`Skipping Harrier: ${problem}.`);
  // Harrier failing (for example running out of GPU memory) shouldn't lose the chat models' results.
  let harrierError: string | null = null;
  const harrier = problem
    ? null
    : await scoreHarrier(ctx).catch((error) => {
        harrierError = String(error);
        ctx.log(`Harrier failed: ${error}`);
        return null;
      });
  const runs = Number(ctx.options.e12Runs ?? 3);
  const models: Record<string, unknown> = {};
  for (const model of chatModels(ctx)) {
    // One model failing (for example running out of GPU memory) shouldn't lose the others' results.
    try {
      const names: Record<string, unknown> = {};
      const run = await withModel(
        ctx,
        ctx.offscreen,
        model,
        async () => {
          for (const window of harrier ? [...WINDOWS, ...NEW_WINDOWS] : []) {
            const groups = harrier?.groups.get(window.id) ?? [];
            if (!groups.length) continue;
            ctx.status(`${model.label}: naming the groups of ${window.id}`);
            const named = await nameGroups(ctx, window.tabs, groups);
            names[window.id] = { ms: named.ms, names: named.names ?? { problem: clip(named.reply) } };
          }
          return scoreVariant(
            shipped,
            runs,
            generate(ctx),
            (message) => ctx.status(`${model.label}: ${message}`),
            NEW_WINDOWS,
          );
        },
        shared.contextWindow,
      );
      const { f1, valid } = run.result.summary;
      ctx.log(
        `${model.label}, Nook's prompt on the new windows: pair F1 ${f1?.toFixed(2) ?? "n/a"}, ${valid} replies checked out.`,
      );
      models[model.id] = { loadMs: run.loadMs, vramGB: run.vramGB, shippedOnNewWindows: run.result, names };
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
      models[model.id] = { error: String(error) };
    }
  }
  return {
    runs,
    skipped: problem,
    harrierError,
    windows: Object.fromEntries([...WINDOWS, ...NEW_WINDOWS].map((w) => [w.id, w.tabs.length])),
    harrier: harrier?.report ?? null,
    models,
  };
}

// ---- The user's own open tabs ----

/** One way of grouping the open tabs, to show next to the others. */
export type OwnGrouping = {
  how: string;
  seconds: number;
  groups: { name: string; titles: string[] }[];
  left: string[];
};

/**
 * Groups `tabs` with Harrier and with each downloaded chat model's shipped prompt. Moves nothing.
 * `show` gets each result for the page; the return value, for the results block, has no titles,
 * names or addresses in it.
 */
export async function runOwnTabs(ctx: RunContext, tabs: WindowTab[], show: (result: OwnGrouping) => void) {
  const window: TestWindow = { id: "own", about: "", tabs };
  const summary: { how: string; seconds: number; groups: number; left: number }[] = [];
  const add = (how: string, ms: number, groups: NamedGroup[]) => {
    const placed = new Set(groups.flatMap((group) => group.tabs));
    const title = (i: number) => tabs[i]?.title ?? "";
    const left = tabs.flatMap((tab, i) => (placed.has(i) ? [] : [tab.title]));
    const seconds = ms / 1000;
    show({ how, seconds, left, groups: groups.map(({ name, tabs: items }) => ({ name, titles: items.map(title) })) });
    summary.push({ how, seconds, groups: groups.length, left: left.length });
  };
  const problem = await harrierProblem(ctx);
  if (problem) ctx.log(`Skipping Harrier: ${problem}.`);
  const similar = problem
    ? null
    : await withHarrier(ctx, async () => {
        ctx.log("Loading Harrier 0.6B from the package…");
        await ctx.offscreen.request({ type: "embedderLoad" }, ctx.status);
        ctx.status("Harrier: comparing your tabs");
        return embed(ctx, tabs);
      });
  const models = chatModels(ctx);
  if (similar && !models.length)
    add(
      "Harrier, unnamed",
      similar.ms,
      similar.groups.map((group, i) => ({ name: `Group ${i + 1}`, tabs: group })),
    );
  for (const model of models) {
    await withModel(
      ctx,
      ctx.offscreen,
      model,
      async () => {
        if (similar?.groups.length) {
          const { names, ms } = await nameGroups(ctx, tabs, similar.groups);
          add(
            `Harrier, named by ${model.label}`,
            similar.ms + ms,
            similar.groups.map((group, i) => ({ name: names?.[i] ?? `Group ${i + 1}`, tabs: group })),
          );
        } else if (similar) add("Harrier", similar.ms, []);
        ctx.status(`${model.label}: Nook's own prompt`);
        const own = await groupWindow(
          window,
          shipped,
          tabs.map((_, i) => i),
          generate(ctx),
        );
        if (own.groups) add(`Nook today, ${model.label}`, own.ms, own.groups);
        else ctx.log(`${model.label}: the reply to Nook's prompt didn't check out (${own.problem}).`);
      },
      shared.contextWindow,
    );
  }
  return { tabs: tabs.length, results: summary };
}
