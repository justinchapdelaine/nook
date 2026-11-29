// Tab grouping quality (E8): made-up windows with an answer key, the prompt
// variants under test, and how a reply is scored against the key. It runs
// the shipped grouping code (prompt, schema, reply check and plan) so the
// scores describe what Nook does; only the system prompt changes between
// variants. Pure, so the unit tests run it in Node.
import type { TopicGroup } from "../../extension/core/tasks/group-tabs";
import {
  groupingPrompt,
  groupingSchema,
  maxTokensForGrouping,
  parseGrouping,
} from "../../extension/core/tasks/group-tabs";
import { NO_GROUP } from "../../extension/features/tabs/group-by-site";
import { planTopicGroups, prepareTopics } from "../../extension/features/tabs/group-by-topic";
import windows from "../fixtures/windows.json";
import type { ChatMessage } from "./protocol";

export type WindowTab = { title: string; url: string; topic: string | null };
export type TestWindow = { id: string; about: string; tabs: WindowTab[] };
export const WINDOWS: TestWindow[] = windows.windows;

/** A group as tab numbers: indexes, from 0, into the window's tabs as the fixture lists them. */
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

function withSystem(messages: ChatMessage[], edit: (system: string) => string): ChatMessage[] {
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

export type Variant = { id: string; about: string; apply: (messages: ChatMessage[]) => ChatMessage[] };

export const VARIANTS: Variant[] = [
  { id: "shipped", about: "the prompt Nook ships", apply: (messages) => messages },
  {
    id: "plainNames",
    about: "folder-style names; never a page title or a site",
    apply: (messages) => withSystem(messages, plainNames),
  },
  {
    id: "merge",
    about: "asks to merge groups about the same subject, person, show or activity",
    apply: (messages) => withSystem(messages, mergeMore),
  },
  {
    id: "plainNamesMerge",
    about: "both changes",
    apply: (messages) => withSystem(messages, (system) => mergeMore(plainNames(system))),
  },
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
 * group, and a group of one tab is not made.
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
    messages: variant.apply(groupingPrompt(prepared.items, [])),
    jsonSchema: groupingSchema(count),
    maxTokens: maxTokensForGrouping(count),
  });
  const base = { reply: reply.text, ms: reply.totalMs, tokens: reply.completionTokens };
  const parsed: TopicGroup[] | { problem: string } =
    reply.finishReason === "length" ? { problem: "cut off at the length limit" } : parseGrouping(reply.text, count);
  if (!Array.isArray(parsed)) return { ...base, groups: null, problem: parsed.problem };
  const groups = planTopicGroups(prepared, parsed, []).map((group) => ({
    name: group.title,
    tabs: group.tabIds.toSorted((a, b) => a - b),
  }));
  return { ...base, groups };
}

// ---- Scores ----

/** Every pair of tabs that share a group, as "i,j" with i < j. */
function pairs(partition: Partition): Set<string> {
  const result = new Set<string>();
  for (const group of partition) {
    const sorted = group.toSorted((a, b) => a - b);
    for (const [k, i] of sorted.entries()) for (const j of sorted.slice(k + 1)) result.add(`${i},${j}`);
  }
  return result;
}

export type PairScore = { precision: number; recall: number; f1: number };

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
  const sets = new Set(predicted.map((group) => group.toSorted((a, b) => a - b).join(",")));
  return key.filter((group) => sets.has(group.toSorted((a, b) => a - b).join(","))).length;
}

/** Agreement between runs: the mean pair F1 over every two runs. Null with fewer than two. */
export function consistency(partitions: Partition[]): number | null {
  const scores: number[] = [];
  for (const [i, a] of partitions.entries()) for (const b of partitions.slice(i + 1)) scores.push(pairScore(a, b).f1);
  return scores.length ? scores.reduce((sum, s) => sum + s, 0) / scores.length : null;
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The site's name in an address: "staples" for www.staples.ca, "wikipedia" for en.wikipedia.org. */
function siteName(url: string): string {
  const labels = new URL(url).hostname.split(".");
  return labels.length > 1 ? (labels[labels.length - 2] as string) : (labels[0] as string);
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
