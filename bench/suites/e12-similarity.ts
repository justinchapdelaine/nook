// E12, grouping tabs by similarity: an embedding model (Harrier) finds which tabs go together, code
// makes the groups, and the chat model only names them. Scored on E8's five windows and on six
// written later, for each Harrier size in the package, next to Nook's own grouping prompt when asked
// for. A second button tries it on the browser's open tabs; those results are shown on the page and
// never saved.
import shared from "../../models/models.json";
import type { Linkage } from "../lib/cluster";
import { cosineDistances } from "../lib/cluster";
import type { TestWindow, WindowTab } from "../lib/fixtures";
import { NEW_WINDOWS, WINDOWS } from "../lib/fixtures";
import type { Partition, Variant } from "../lib/grouping-quality";
import { groupWindow, keyPartition, pairScore, scoreVariant, VARIANTS } from "../lib/grouping-quality";
import { harrierBuilds } from "../lib/harrier";
import type { BenchModel } from "../lib/models";
import type { HarrierBuild } from "../lib/protocol";
import type { Grouping, NamedGroup } from "../lib/similarity-groups";
import {
  joinSameNames,
  MAX_NAMING_TOKENS,
  NAMING_SCHEMA,
  namingPrompt,
  parseName,
  similarityGroups,
  tabTexts,
} from "../lib/similarity-groups";
import type { RunContext } from "./context";
import { clip, mean, median, preferredVariant, request, usable, withModel } from "./context";

/**
 * How each model's distances become groups. Picked on E8's windows with the original models' weights
 * compressed the same way, before the new windows were scored.
 */
const PICKED: Record<string, Grouping> = {
  "harrier-0.6b": { linkage: "average", cutoff: 0.24 },
  "harrier-270m": { linkage: "average", cutoff: 0.2 },
};
const LINKAGES: Linkage[] = ["average", "complete"];
const CUTOFFS = [0.14, 0.16, 0.18, 0.2, 0.22, 0.24, 0.26, 0.28, 0.3];
const CHAT_FAMILIES = ["Qwen3.5-2B", "Qwen3.5-4B"];
const ALL_WINDOWS = [...WINDOWS, ...NEW_WINDOWS];

const shipped = VARIANTS[0] as Variant;

const picked = ({ id }: HarrierBuild): Grouping => {
  const grouping = PICKED[id];
  if (!grouping) throw new Error(`No cutoff picked for ${id}`);
  return grouping;
};

/** Runs `body`, which loads a Harrier model, then unloads it and drops WebLLM's stored copy of its files. */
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

async function embed(ctx: RunContext, build: HarrierBuild, tabs: readonly WindowTab[]) {
  const { vectors, tokens, ms } = await ctx.offscreen.request({ type: "embed", texts: tabTexts(tabs) });
  const start = performance.now();
  const distances = cosineDistances(vectors);
  const groups = similarityGroups(distances, picked(build));
  return { distances, groups, tokens, ms, groupingMs: performance.now() - start };
}

/** Asks the loaded chat model for a name for each group, one at a time. */
async function nameGroups(ctx: RunContext, tabs: readonly WindowTab[], groups: Partition) {
  const named: NamedGroup[] = [];
  const problems: string[] = [];
  let ms = 0;
  for (const [i, group] of groups.entries()) {
    const titles = group.map((tab) => tabs[tab]?.title ?? "");
    const reply = await ctx.offscreen.request(
      request(namingPrompt(titles), MAX_NAMING_TOKENS, { jsonSchema: NAMING_SCHEMA }),
    );
    ms += reply.totalMs;
    const name = parseName(reply.text);
    if (!name) problems.push(clip(reply.text));
    named.push({ name: name ?? `Group ${i + 1}`, tabs: group });
  }
  return { named, ms, problems };
}

const generate =
  (ctx: RunContext): Parameters<typeof scoreVariant>[2] =>
  ({ messages, jsonSchema, maxTokens }) =>
    ctx.offscreen.request(request(messages, maxTokens, { jsonSchema }));

const chatModels = (ctx: RunContext): BenchModel[] =>
  CHAT_FAMILIES.flatMap((family) => usable(ctx, preferredVariant(ctx, family), family) ?? []);

/** The Harrier models that can run here; the log says why any can't. */
async function usableHarriers(ctx: RunContext): Promise<HarrierBuild[]> {
  const builds = await harrierBuilds();
  if (!builds.length) ctx.log("Skipping Harrier: this bench package was built without it.");
  return builds.filter((build) => {
    if (!build.needsF16 || ctx.shaderF16) return true;
    ctx.log(`Skipping ${build.name}: this GPU has no shader-f16, which its ${build.quantization} build needs.`);
    return false;
  });
}

/** Mean pair F1 over `windows` for one way of grouping. */
const meanF1 = (windows: readonly TestWindow[], distances: Map<string, number[][]>, grouping: Grouping) =>
  mean(
    windows.map((w) => pairScore(similarityGroups(distances.get(w.id) as number[][], grouping), keyPartition(w)).f1),
  );

const scoreSets = (score: (windows: readonly TestWindow[]) => number | null) => ({
  e8Windows: score(WINDOWS),
  newWindows: score(NEW_WINDOWS),
});

async function scoreHarrier(ctx: RunContext, build: HarrierBuild) {
  return withHarrier(ctx, async () => {
    ctx.log(`Loading ${build.name} from the package…`);
    const first = await ctx.offscreen.request({ type: "embedderLoad", build }, ctx.status);
    // The first load also copies the files out of the package; the second is what a user would wait for.
    const again = await ctx.offscreen.request({ type: "embedderLoad", build }, ctx.status);
    ctx.log(`Loaded in ${(first.ms / 1000).toFixed(1)} s, then again in ${(again.ms / 1000).toFixed(1)} s.`);
    const distances = new Map<string, number[][]>();
    const groups = new Map<string, Partition>();
    const windows: Record<string, unknown> = {};
    const times: number[] = [];
    for (const window of ALL_WINDOWS) {
      ctx.status(`${build.name}: ${window.id}`);
      const result = await embed(ctx, build, window.tabs);
      distances.set(window.id, result.distances);
      groups.set(window.id, result.groups);
      times.push(result.ms + result.groupingMs);
      const { f1, precision, recall } = pairScore(result.groups, keyPartition(window));
      windows[window.id] = {
        ...{ f1, precision, recall, ms: result.ms, groupingMs: result.groupingMs, tokens: result.tokens },
        groups: result.groups.map((group) => group.map((i) => i + 1).join(" ")),
      };
    }
    const vramGB = await ctx.askVram(`${build.name} after grouping`);
    const f1 = scoreSets((set) => meanF1(set, distances, picked(build)));
    ctx.log(
      `${build.name}: pair F1 ${f1.e8Windows?.toFixed(2)} on E8's windows, ${f1.newWindows?.toFixed(2)} on the new ones.`,
    );
    return {
      build,
      groups,
      report: {
        build,
        firstLoadMs: first.ms,
        loadMs: again.ms,
        vramGB,
        picked: picked(build),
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

/** Names every window's groups, and scores them again once groups with the same name are joined. */
async function scoreNames(ctx: RunContext, label: string, groups: Map<string, Partition>) {
  const scores = new Map<string, number>();
  const times: number[] = [];
  const names: Record<string, string[]> = {};
  const problems: string[] = [];
  for (const window of ALL_WINDOWS) {
    ctx.status(`${label}: ${window.id}`);
    const result = await nameGroups(ctx, window.tabs, groups.get(window.id) ?? []);
    const joined = joinSameNames(result.named);
    scores.set(
      window.id,
      pairScore(
        joined.map((group) => group.tabs),
        keyPartition(window),
      ).f1,
    );
    names[window.id] = result.named.map(({ name, tabs }) => `${name}: ${tabs.map((i) => i + 1).join(" ")}`);
    times.push(result.ms);
    problems.push(...result.problems);
  }
  return {
    f1: scoreSets((set) => mean(set.map((window) => scores.get(window.id) ?? 0))),
    medianMs: median(times),
    names,
    problems,
  };
}

export async function runSimilarity(ctx: RunContext) {
  const builds = await usableHarriers(ctx);
  const vramBaselineGB = builds.length ? await ctx.askVram("before loading any model (baseline)") : null;
  const scored: Awaited<ReturnType<typeof scoreHarrier>>[] = [];
  const harrier: Record<string, unknown> = {};
  for (const build of builds) {
    // One model failing (for example running out of GPU memory) shouldn't lose the others' results.
    try {
      const result = await scoreHarrier(ctx, build);
      scored.push(result);
      harrier[build.id] = result.report;
    } catch (error) {
      ctx.log(`${build.name} failed: ${error}`);
      harrier[build.id] = { error: String(error) };
    }
  }
  const runs = Number(ctx.options.e12Runs ?? 3);
  const models: Record<string, unknown> = {};
  for (const model of chatModels(ctx)) {
    try {
      const run = await withModel(
        ctx,
        ctx.offscreen,
        model,
        async () => {
          const named: Record<string, unknown> = {};
          for (const { build, groups } of scored)
            named[build.id] = await scoreNames(ctx, `${model.label}, naming ${build.name}'s groups`, groups);
          const own =
            ctx.options.e12Shipped &&
            (await scoreVariant(
              shipped,
              runs,
              generate(ctx),
              (message) => ctx.status(`${model.label}: ${message}`),
              NEW_WINDOWS,
            ));
          return { named, own: own || undefined };
        },
        shared.contextWindow,
      );
      const { named, own } = run.result;
      if (own)
        ctx.log(
          `${model.label}, Nook's prompt on the new windows: pair F1 ${own.summary.f1?.toFixed(2) ?? "n/a"}, ${own.summary.valid} replies checked out.`,
        );
      models[model.id] = { loadMs: run.loadMs, vramGB: run.vramGB, named, shippedOnNewWindows: own };
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
      models[model.id] = { error: String(error) };
    }
  }
  return {
    runs,
    vramBaselineGB,
    windows: Object.fromEntries(ALL_WINDOWS.map((w) => [w.id, w.tabs.length])),
    harrier,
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
 * Groups `tabs` with each Harrier model and with each downloaded chat model's shipped prompt. Moves
 * nothing. `show` gets each result for the page; the return value, for the results block, has no
 * titles, names or addresses in it.
 */
export async function runOwnTabs(ctx: RunContext, tabs: WindowTab[], show: (result: OwnGrouping) => void) {
  const window: TestWindow = { id: "own", about: "", tabs };
  const summary: { how: string; seconds: number; groups: number[]; left: number }[] = [];
  const add = (how: string, ms: number, groups: NamedGroup[]) => {
    const placed = new Set(groups.flatMap((group) => group.tabs));
    const title = (i: number) => tabs[i]?.title ?? "";
    const left = tabs.flatMap((tab, i) => (placed.has(i) ? [] : [tab.title]));
    const seconds = ms / 1000;
    show({ how, seconds, left, groups: groups.map(({ name, tabs: items }) => ({ name, titles: items.map(title) })) });
    summary.push({ how, seconds, groups: groups.map((group) => group.tabs.length), left: left.length });
  };
  const similar: { name: string; ms: number; groups: Partition }[] = [];
  for (const build of await usableHarriers(ctx)) {
    try {
      const { ms, groups } = await withHarrier(ctx, async () => {
        ctx.log(`Loading ${build.name} from the package…`);
        await ctx.offscreen.request({ type: "embedderLoad", build }, ctx.status);
        ctx.status(`${build.name}: comparing your tabs`);
        return embed(ctx, build, tabs);
      });
      similar.push({ name: build.name, ms, groups });
    } catch (error) {
      ctx.log(`${build.name} failed: ${error}`);
    }
  }
  const models = chatModels(ctx);
  if (!models.length)
    for (const { name, ms, groups } of similar)
      add(
        `${name}, unnamed`,
        ms,
        groups.map((group, i) => ({ name: `Group ${i + 1}`, tabs: group })),
      );
  for (const model of models) {
    // One model failing shouldn't lose the groups already found.
    try {
      await withModel(
        ctx,
        ctx.offscreen,
        model,
        async () => {
          for (const { name, ms, groups } of similar) {
            ctx.status(`${model.label}: naming ${name}'s groups`);
            const result = await nameGroups(ctx, tabs, groups);
            add(`${name}, named by ${model.label}`, ms + result.ms, joinSameNames(result.named));
          }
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
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
    }
  }
  return { tabs: tabs.length, results: summary };
}
