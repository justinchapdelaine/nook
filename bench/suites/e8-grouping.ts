// E8, tab grouping quality: the shipped grouping prompt and a few variants,
// on five made-up windows with an answer key, several runs each. Scores how
// closely the groups match the key, how many replies check out, how alike
// the runs are, how groups are named, and time per reply.
import shared from "../../models/models.json";
import type { GroupingReply, GroupingRequest, RunResult, Variant, WindowTab } from "../lib/grouping-quality";
import {
  consistency,
  copiesTitle,
  exactGroups,
  groupWindow,
  keyPartition,
  namesSite,
  pairScore,
  tabOrder,
  VARIANTS,
  WINDOWS,
} from "../lib/grouping-quality";
import type { RunContext } from "./context";
import { mean, median, preferredVariant, request, usable, withModel } from "./context";

export async function runGroupingQuality(ctx: RunContext) {
  const runs = Number(ctx.options.e8Runs ?? 3);
  const families = ["Qwen3.5-2B", ...(ctx.options.e8Small ? ["Qwen3.5-0.8B"] : [])];
  const results: Record<string, unknown> = {};
  for (const family of families) {
    const model = usable(ctx, preferredVariant(ctx, family), family);
    if (!model) continue;
    const client = ctx.offscreen;
    // One model failing (for example running out of GPU memory) shouldn't lose the others' results.
    try {
      const run = await withModel(
        ctx,
        client,
        model,
        async () => {
          const variants: Record<string, unknown> = {};
          for (const variant of VARIANTS) {
            const scored = await scoreVariant(
              variant,
              runs,
              async ({ messages, jsonSchema, maxTokens }) =>
                client.request(request(messages, maxTokens, { jsonSchema })),
              (message) => ctx.status(`${model.label}: ${message}`),
            );
            const { f1, valid } = scored.summary;
            ctx.log(`${model.label} ${variant.id}: pair F1 ${f1?.toFixed(2) ?? "n/a"}, ${valid} replies checked out.`);
            variants[variant.id] = scored;
          }
          return variants;
        },
        // The window Nook loads every model with.
        shared.contextWindow,
      );
      results[model.id] = { loadMs: run.loadMs, variants: run.result };
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
      results[model.id] = { error: String(error) };
    }
  }
  return {
    runs,
    temperature: 0,
    order: "run 1 in the fixture's tab order, later runs in a fixed shuffle",
    windows: Object.fromEntries(WINDOWS.map((w) => [w.id, w.tabs.length])),
    models: results,
  };
}

type Groups = NonNullable<RunResult["groups"]>;
const partition = (groups: Groups) => groups.map((group) => group.tabs);

/** A group as the results show it: its name and tab numbers from 1, in fixture order. */
const describe = (group: { name: string; tabs: number[] }) =>
  `${group.name}: ${group.tabs.map((i) => i + 1).join(" ")}`;

/**
 * Runs every window `runs` times with one variant and scores the replies.
 * Scores cover the replies that checked out; the others are counted and
 * their problems listed.
 */
export async function scoreVariant(
  variant: Variant,
  runs: number,
  generate: (request: GroupingRequest) => Promise<GroupingReply>,
  progress: (message: string) => void = () => {},
) {
  const perWindow: Record<string, unknown> = {};
  const all = { f1: [] as number[], precision: [] as number[], recall: [] as number[], consistency: [] as number[] };
  const times: number[] = [];
  const tokens: number[] = [];
  let valid = 0;
  let exact = 0;
  let keyGroups = 0;
  let names = 0;
  let siteNames = 0;
  let titleCopies = 0;
  for (const window of WINDOWS) {
    const key = keyPartition(window);
    const results: RunResult[] = [];
    for (let run = 0; run < runs; run++) {
      progress(`${variant.id}: ${window.id}, run ${run + 1} of ${runs}`);
      try {
        results.push(await groupWindow(window, variant, tabOrder(window.tabs.length, run), generate));
      } catch (error) {
        results.push({ groups: null, problem: String(error), reply: "", ms: Number.NaN, tokens: Number.NaN });
      }
    }
    const scores = results.map((result) => (result.groups ? pairScore(partition(result.groups), key) : null));
    const checked = results.flatMap((result) => (result.groups ? [result.groups] : []));
    const agreement = consistency(checked.map(partition));
    for (const groups of checked) {
      valid++;
      keyGroups += key.length;
      exact += exactGroups(partition(groups), key);
      for (const group of groups) {
        const tabs = group.tabs.map((i) => window.tabs[i] as WindowTab);
        names++;
        if (namesSite(group.name, tabs)) siteNames++;
        if (copiesTitle(group.name, tabs)) titleCopies++;
      }
    }
    for (const score of scores) {
      if (!score) continue;
      all.f1.push(score.f1);
      all.precision.push(score.precision);
      all.recall.push(score.recall);
    }
    if (agreement !== null) all.consistency.push(agreement);
    // A request that threw has no time (NaN), which median() skips.
    times.push(...results.map((result) => result.ms));
    tokens.push(...results.map((result) => result.tokens));
    const first = checked[0];
    perWindow[window.id] = {
      f1: scores.map((score) => score?.f1 ?? null),
      consistency: agreement,
      groups: checked.map((groups) => groups.length),
      keyGroups: key.length,
      names: [...new Set(checked.flatMap((groups) => groups.map((group) => group.name)))],
      firstChecked: first?.map(describe) ?? null,
      problems: results.flatMap((result, run) =>
        result.problem ? [{ run, problem: result.problem, reply: result.reply.slice(0, 200) }] : [],
      ),
    };
  }
  return {
    about: variant.about,
    summary: {
      f1: mean(all.f1),
      precision: mean(all.precision),
      recall: mean(all.recall),
      consistency: mean(all.consistency),
      valid: `${valid}/${runs * WINDOWS.length}`,
      exactKeyGroups: `${exact}/${keyGroups}`,
      siteNames: `${siteNames}/${names}`,
      titleCopies: `${titleCopies}/${names}`,
      medianMs: median(times),
      medianTokens: median(tokens),
    },
    windows: perWindow,
  };
}
