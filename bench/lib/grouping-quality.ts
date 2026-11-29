// Tab grouping quality (E8): made-up windows with an answer key, the prompt
// variants under test, and how a reply is scored against the key. It runs
// the shipped grouping code (prompt, schema, reply check and plan) so the
// scores describe what Nook does; only the system prompt changes between
// variants. Pure, so the unit tests run it in Node.
import {
  checkReply,
  groupingPrompt,
  groupingSchema,
  maxTokensForGrouping,
} from "../../extension/core/tasks/group-tabs";
import { NO_GROUP } from "../../extension/features/tabs/group-by-site";
import { planTopicGroups, prepareTopics } from "../../extension/features/tabs/group-by-topic";
import type { TestWindow, WindowTab } from "./fixtures";
import { WINDOWS } from "./fixtures";
import type { ChatMessage } from "./protocol";

/** Groups as tab numbers: indexes, from 0, into the window's tabs as the fixture lists them, ascending in each group. */
export type Partition = number[][];

/** The answer key: one group per topic, in fixture order. Tabs with no topic are in no group. */
export function keyPartition(window: TestWindow): Partition {
  const byTopic = Map.groupBy(
    window.tabs.flatMap((tab, i) => (tab.topic ? [{ topic: tab.topic, i }] : [])),
    (entry) => entry.topic,
  );
  return [...byTopic.values()].map((entries) => entries.map((entry) => entry.i));
}

// ---- Prompt variants ----

/** The naming sentence of the shipped prompt, which two variants replace. */
const SHIPPED_NAMING =
  "Name each group in one to three words for what its tabs are about, such as Lisbon trip or Kitchen shopping, " +
  "not for the website they are on.";

const PLAIN_NAMING =
  "Name each group the way a person would label a folder: one to three plain words for the subject or activity its tabs share, " +
  "such as Paris trip, Kitchen remodel or Learning Japanese. Never copy a page title, and never name a group after a website, store or brand.";

const MERGE =
  " Before you reply, look over your groups: when two are about the same subject, person, show or activity, make them one, " +
  "even when their sites differ. A group of one tab is a last resort.";

/** The prompt with a variant's edit made to its system message. */
export function applyVariant(variant: Variant, messages: ChatMessage[]): ChatMessage[] {
  const { edit } = variant;
  if (!edit) return messages;
  const [system, ...rest] = messages;
  if (system?.role !== "system") throw new Error("The grouping prompt has no system message");
  const content = edit(system.content);
  // Fail loudly if the shipped prompt changed and a variant no longer applies.
  if (content === system.content) throw new Error("A prompt variant didn't change the shipped prompt");
  return [{ role: "system", content }, ...rest];
}

const plainNames = (system: string) => system.replace(SHIPPED_NAMING, PLAIN_NAMING);
// After the sentence on existing groups, before the reply shape.
const mergeMore = (system: string) => system.replace(/(use its name exactly\.)/, `$1${MERGE}`);

/** A prompt under test: the shipped one, or it with `edit` made to the system message. */
export type Variant = { id: string; about: string; edit?: (system: string) => string };

export const VARIANTS: Variant[] = [
  { id: "shipped", about: "the prompt Nook ships" },
  { id: "plainNames", about: "folder-style names; never a page title or a site", edit: plainNames },
  { id: "merge", about: "asks to merge groups about the same subject, person, show or activity", edit: mergeMore },
  { id: "plainNamesMerge", about: "both changes", edit: (system) => mergeMore(plainNames(system)) },
];

// ---- One run ----

/** A small seeded random number generator (mulberry32), so every machine sees the same orders. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The tab order for a run: the fixture's order for run 0, a fixed shuffle
 * for each later run. At temperature 0 the same prompt always gets the same
 * reply, so the later runs see the window in another order instead.
 */
export function tabOrder(count: number, run: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  if (run === 0) return order;
  const next = random(run * 7919 + count);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j] as number, order[i] as number];
  }
  return order;
}

export type GroupingRequest = { messages: ChatMessage[]; jsonSchema: string; maxTokens: number };
export type GroupingReply = { text: string; finishReason: string | null; totalMs: number; completionTokens: number };

export type RunResult = {
  /** Groups Nook would make, with their names; tabs in no group are left out. Null when the reply didn't check out. */
  groups: { name: string; tabs: number[] }[] | null;
  problem?: string;
  reply: string;
  ms: number;
  tokens: number;
};

/**
 * Asks for one grouping of `window`, its tabs in `order`, the way Nook does
 * on its first try (temperature 0, the reply held to the schema), and turns
 * the reply into the groups Nook would make: names that match become one
 * group, and a group of one tab is not made. Every window fits one request,
 * so the itemsThatFit cut never applies.
 */
export async function groupWindow(
  window: TestWindow,
  variant: Variant,
  order: number[],
  generate: (request: GroupingRequest) => Promise<GroupingReply>,
): Promise<RunResult> {
  const tabs = order.map((i) => ({
    id: i,
    url: window.tabs[i]?.url,
    title: window.tabs[i]?.title,
    pinned: false,
    groupId: NO_GROUP,
  }));
  const prepared = prepareTopics(tabs, []);
  const count = prepared.items.length;
  const reply = await generate({
    messages: applyVariant(variant, groupingPrompt(prepared.items, [])),
    jsonSchema: groupingSchema(count),
    maxTokens: maxTokensForGrouping(count),
  });
  const base = { reply: reply.text, ms: reply.totalMs, tokens: reply.completionTokens };
  const parsed = checkReply(reply.text, reply.finishReason, count);
  if (!Array.isArray(parsed)) return { ...base, groups: null, problem: parsed.problem };
  const groups = planTopicGroups(prepared, parsed, []).map((group) => ({
    name: group.title,
    tabs: group.tabIds.toSorted((a, b) => a - b),
  }));
  return { ...base, groups };
}

// ---- Scores ----

/** The mean of the finite values; null when there are none. */
const mean = (values: readonly number[]) => {
  const finite = values.filter(Number.isFinite);
  return finite.length ? finite.reduce((a, b) => a + b, 0) / finite.length : null;
};

const median = (values: readonly number[]) => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[mid] : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/** Every pair of tabs that share a group, as "i,j" with i < j. */
function pairs(partition: Partition): Set<string> {
  const result = new Set<string>();
  for (const group of partition) {
    for (const [k, i] of group.entries()) for (const j of group.slice(k + 1)) result.add(`${i},${j}`);
  }
  return result;
}

type PairScore = { precision: number; recall: number; f1: number };

/**
 * Agreement on which tabs go together, over pairs of tabs. Precision: of the
 * pairs grouped together, the share the key also puts together (low when
 * unrelated tabs are merged). Recall: of the key's pairs, the share grouped
 * together (low when a topic is split or left ungrouped). F1 is their
 * harmonic mean. Two partitions with no pairs at all agree fully.
 */
export function pairScore(predicted: Partition, key: Partition): PairScore {
  const p = pairs(predicted);
  const k = pairs(key);
  const shared = [...p].filter((pair) => k.has(pair)).length;
  const precision = p.size ? shared / p.size : k.size ? 0 : 1;
  const recall = k.size ? shared / k.size : p.size ? 0 : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}

/** How many of the key's groups a partition has exactly, the same tabs and no others. */
export function exactGroups(predicted: Partition, key: Partition): number {
  const sets = new Set(predicted.map((group) => group.join(",")));
  return key.filter((group) => sets.has(group.join(","))).length;
}

/** Agreement between runs: the mean pair F1 over every two runs. Null with fewer than two. */
export function consistency(partitions: Partition[]): number | null {
  const scores: number[] = [];
  for (const [i, a] of partitions.entries()) for (const b of partitions.slice(i + 1)) scores.push(pairScore(a, b).f1);
  return mean(scores);
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The site's name in an address: "staples" for www.staples.ca, "wikipedia" for en.wikipedia.org. */
function siteName(url: string): string {
  const labels = new URL(url).hostname.split(".");
  return labels.at(-2) ?? labels[0] ?? "";
}

/** Whether a group name names one of its tabs' sites, such as "Twitch streams" or "Wikipedia Main". */
export function namesSite(name: string, tabs: readonly WindowTab[]): boolean {
  const sites = new Set(tabs.map((tab) => siteName(tab.url)));
  return words(name).some((word) => sites.has(word));
}

/** Whether a name of three or more words is copied from one of its tabs' titles, such as "Staples Next-Day Shipping". */
export function copiesTitle(name: string, tabs: readonly WindowTab[]): boolean {
  const nameWords = words(name);
  if (nameWords.length < 3) return false;
  const phrase = nameWords.join(" ");
  return tabs.some((tab) => ` ${words(tab.title).join(" ")} `.includes(` ${phrase} `));
}

// ---- Scoring a variant ----

/** A group as the results show it: its name and tab numbers from 1, in fixture order. */
const describe = (group: { name: string; tabs: number[] }) =>
  `${group.name}: ${group.tabs.map((i) => i + 1).join(" ")}`;

/** What one run that checked out scored. */
type Checked = PairScore & {
  partition: Partition;
  exact: number;
  names: number;
  siteNames: number;
  titleCopies: number;
};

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
  const checked: Checked[] = [];
  const agreements: number[] = [];
  const replies: RunResult[] = [];
  let keyGroups = 0;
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
    const scored = results.map((result): Checked | null => {
      if (!result.groups) return null;
      const partition = result.groups.map((group) => group.tabs);
      const named = result.groups.map((group) => ({
        name: group.name,
        tabs: group.tabs.map((i) => window.tabs[i] as WindowTab),
      }));
      return {
        ...pairScore(partition, key),
        partition,
        exact: exactGroups(partition, key),
        names: named.length,
        siteNames: named.filter((group) => namesSite(group.name, group.tabs)).length,
        titleCopies: named.filter((group) => copiesTitle(group.name, group.tabs)).length,
      };
    });
    const windowChecked = scored.filter((score) => score !== null);
    const agreement = consistency(windowChecked.map((score) => score.partition));
    checked.push(...windowChecked);
    if (agreement !== null) agreements.push(agreement);
    replies.push(...results);
    keyGroups += key.length * windowChecked.length;
    const groups = results.flatMap((result) => (result.groups ? [result.groups] : []));
    perWindow[window.id] = {
      f1: scored.map((score) => score?.f1 ?? null),
      consistency: agreement,
      groups: groups.map((g) => g.length),
      keyGroups: key.length,
      names: [...new Set(groups.flat().map((group) => group.name))],
      firstChecked: groups[0]?.map(describe) ?? null,
      problems: results.flatMap((result, run) =>
        result.problem ? [{ run, problem: result.problem, reply: result.reply.slice(0, 200) }] : [],
      ),
    };
  }
  const total = (field: "exact" | "names" | "siteNames" | "titleCopies") =>
    checked.reduce((sum, score) => sum + score[field], 0);
  return {
    about: variant.about,
    summary: {
      f1: mean(checked.map((score) => score.f1)),
      precision: mean(checked.map((score) => score.precision)),
      recall: mean(checked.map((score) => score.recall)),
      consistency: mean(agreements),
      valid: `${checked.length}/${runs * WINDOWS.length}`,
      exactKeyGroups: `${total("exact")}/${keyGroups}`,
      siteNames: `${total("siteNames")}/${total("names")}`,
      titleCopies: `${total("titleCopies")}/${total("names")}`,
      // A request that threw has no time (NaN), which median() skips.
      medianMs: median(replies.map((result) => result.ms)),
      medianTokens: median(replies.map((result) => result.tokens)),
    },
    windows: perWindow,
  };
}
