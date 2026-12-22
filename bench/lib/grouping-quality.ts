// Tab grouping quality (E8): made-up windows with an answer key, the prompt
// variants under test, and how a reply is scored against the key. It runs
// the prompt Nook shipped up to 0.9 (window-prompt.ts), with the plan Nook
// still makes of the groups; only the system prompt changes between
// variants, apart from one that tries another reply format (one topic per
// tab). Pure, so the unit tests run it in Node.
import type { TopicGroup } from "../../extension/core/tasks/group-tabs";
import { MAX_NAME_CHARS } from "../../extension/core/tasks/group-tabs";
import { NO_GROUP } from "../../extension/features/tabs/group-by-site";
import type { PreparedTopics } from "../../extension/features/tabs/group-by-topic";
import { planTopicGroups, prepareTopics } from "../../extension/features/tabs/group-by-topic";
import type { TestWindow, WindowTab } from "./fixtures";
import { WINDOWS } from "./fixtures";
import type { ChatMessage } from "./protocol";
import { mean, median } from "./stats";
import type { WindowGroup } from "./window-prompt";
import { checkReply, groupingPrompt, groupingSchema, maxTokensForGrouping } from "./window-prompt";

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

/** The prompt with a variant's system message: the shipped one edited, or the per-tab one. */
export function applyVariant(variant: Variant, messages: ChatMessage[]): ChatMessage[] {
  const { edit, perTab } = variant;
  if (!edit && !perTab) return messages;
  const [system, ...rest] = messages;
  if (system?.role !== "system") throw new Error("The grouping prompt has no system message");
  // The per-tab message repeats the shipped sentence on how a tab is shown, so the tab lines must still match it.
  if (perTab) replaceIn(system.content, TAB_LINES, TAB_LINES);
  return [{ role: "system", content: edit ? edit(system.content) : PER_TAB_SYSTEM }, ...rest];
}

/** Replaces `from` in `text`, failing loudly when the shipped prompt no longer has it. */
function replaceIn(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`The shipped grouping prompt no longer says "${from.slice(0, 40)}…"`);
  return text.replace(from, to);
}

const plainNames = (system: string) => replaceIn(system, SHIPPED_NAMING, PLAIN_NAMING);
// After the sentence on existing groups, before the reply shape.
const EXISTING = "use its name exactly.";
const mergeMore = (system: string) => replaceIn(system, EXISTING, `${EXISTING}${MERGE}`);

/**
 * A prompt under test: the shipped one, or it with `edit` made to the system
 * message. A `perTab` variant asks for another reply instead: one topic per
 * tab, which code then groups (see perTabSystem).
 */
export type Variant = { id: string; about: string; edit?: (system: string) => string; perTab?: true };

// ---- One topic per tab ----

/** The topic a per-tab reply gives a tab that fits nothing else; such a tab stays in no group. */
const OTHER = "Other";
/** Catch-all labels a small model may write for "Other", given in lower case. */
const isOther = (topic: string) =>
  /^(others?|misc|miscellaneous|other tabs|none|uncategori[sz]ed)$/.test(topic.replace(/[^\p{L} ]/gu, "").trim());

/** The shipped prompt's sentence on how each tab is shown, which the per-tab message repeats. */
const TAB_LINES = "Each numbered line is one tab: its title, then its address in brackets. ";

/** The system message of the per-tab format; the tab lines are the shipped prompt's. */
const PER_TAB_SYSTEM =
  "You sort browser tabs by topic, such as a trip, a project, shopping, news or a subject. " +
  TAB_LINES +
  "For every tab, in order, write the topic it belongs to in one to three plain words, such as Paris trip, Kitchen remodel or Learning Japanese. " +
  "Tabs about the same thing get exactly the same topic, even when their sites differ, so use as few topics as make sense. " +
  "Never name a topic after a website, store or brand. " +
  `A tab that fits with no other tab gets the topic ${OTHER}. ` +
  'Reply with JSON only, in this shape: {"topics":["Topic of tab 1","Topic of tab 2"]}';

/** Exactly one topic per tab, so no tab is left out or repeated. */
export function perTabSchema(count: number): string {
  return JSON.stringify({
    type: "object",
    properties: {
      topics: {
        type: "array",
        minItems: count,
        maxItems: count,
        items: { type: "string", minLength: 1, maxLength: MAX_NAME_CHARS },
      },
    },
    required: ["topics"],
    additionalProperties: false,
  });
}

/**
 * Turns a per-tab reply into groups as parseGrouping returns them: tabs with
 * the same topic (ignoring case) form one group, named as the topic first
 * appears; tabs marked "Other", or a catch-all like it, are in none.
 */
export function parsePerTab(
  reply: string,
  finishReason: string | null,
  count: number,
): WindowGroup[] | { problem: string } {
  if (finishReason === "length") return { problem: "cut off at the length limit" };
  let topics: unknown;
  try {
    topics = (JSON.parse(reply) as { topics?: unknown } | null)?.topics;
  } catch {
    return { problem: "not JSON" };
  }
  if (!Array.isArray(topics) || topics.length !== count || !topics.every((t) => typeof t === "string" && t.trim()))
    return { problem: "not one topic per tab" };
  const groups = new Map<string, WindowGroup>();
  for (const [i, topic] of (topics as string[]).entries()) {
    const name = topic.replace(/\s+/g, " ").trim();
    const key = name.toLowerCase();
    if (isOther(key)) continue;
    const group = groups.get(key) ?? { name, items: [] };
    group.items.push(i);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export const VARIANTS: Variant[] = [
  { id: "shipped", about: "the prompt Nook shipped up to 0.9" },
  { id: "plainNames", about: "folder-style names; never a page title or a site", edit: plainNames },
  { id: "merge", about: "asks to merge groups about the same subject, person, show or activity", edit: mergeMore },
  { id: "plainNamesMerge", about: "both changes", edit: (system) => mergeMore(plainNames(system)) },
  { id: "perTab", about: "one topic per tab, grouped in code; tabs on their own get Other", perTab: true },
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

/** A group with its name, its tabs as in a Partition. */
export type NamedGroup = { name: string; tabs: number[] };

/** A window's tabs, taken in `order`, as Nook would hand them to a model: ungrouped, in a window with no groups. */
export const prepareTabs = (
  tabs: readonly Pick<WindowTab, "title" | "url">[],
  order: readonly number[] = [...tabs.keys()],
): PreparedTopics =>
  prepareTopics(
    order.map((i) => ({ id: i, url: tabs[i]?.url, title: tabs[i]?.title, pinned: false, groupId: NO_GROUP })),
    [],
  );

/** The groups Nook would make of a model's answer: names that match become one group, and a group of one tab is not made. */
export const plannedGroups = (prepared: PreparedTopics, topics: readonly TopicGroup[]): NamedGroup[] =>
  planTopicGroups(prepared, topics).map((group) => ({
    name: group.title,
    tabs: group.tabIds.toSorted((a, b) => a - b),
  }));

export type RunResult = {
  /** Groups Nook would make, with their names; tabs in no group are left out. Null when the reply didn't check out. */
  groups: NamedGroup[] | null;
  problem?: string;
  reply: string;
  ms: number;
  tokens: number;
};

/**
 * Asks for one grouping of `window`, its tabs in `order`, the way Nook did
 * up to 0.9 on its first try (temperature 0, the reply held to the schema), and turns
 * the reply into the groups Nook would make. Every window fits one request,
 * so the itemsThatFit cut never applies.
 */
export async function groupWindow(
  window: TestWindow,
  variant: Variant,
  order: number[],
  generate: (request: GroupingRequest) => Promise<GroupingReply>,
): Promise<RunResult> {
  const prepared = prepareTabs(window.tabs, order);
  const count = prepared.items.length;
  const reply = await generate({
    messages: applyVariant(variant, groupingPrompt(prepared.items)),
    jsonSchema: variant.perTab ? perTabSchema(count) : groupingSchema(count),
    // The shipped budget: room for one name per tab even in indented JSON, so neither format is cut short sooner.
    maxTokens: maxTokensForGrouping(count),
  });
  const base = { reply: reply.text, ms: reply.totalMs, tokens: reply.completionTokens };
  const parsed = variant.perTab
    ? parsePerTab(reply.text, reply.finishReason, count)
    : checkReply(reply.text, reply.finishReason, count);
  if (!Array.isArray(parsed)) return { ...base, groups: null, problem: parsed.problem };
  return { ...base, groups: plannedGroups(prepared, parsed) };
}

// ---- Scores ----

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

/**
 * The words of a host that can name a site: every label but the last, of
 * four letters or more, so country and government parts such as "gc" and
 * "qc" are skipped. A rough hint, as is any check without a public suffix list.
 */
const siteWords = (url: string) =>
  new URL(url).hostname
    .split(".")
    .slice(0, -1)
    .filter((label) => label.length >= 4 && label !== "www");

/**
 * Whether a group name names one of its tabs' sites, such as "Twitch streams",
 * "Wikipedia Main" or "Linktree" (linktr.ee): a word that is a site word, or
 * starts with one of five letters or more.
 */
export function namesSite(name: string, tabs: readonly WindowTab[]): boolean {
  const sites = new Set(tabs.flatMap((tab) => siteWords(tab.url)));
  return words(name).some(
    (word) => sites.has(word) || [...sites].some((site) => site.length >= 5 && word.startsWith(site)),
  );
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
export const describeGroup = (group: NamedGroup) => `${group.name}: ${group.tabs.map((i) => i + 1).join(" ")}`;

/** What one run that checked out scored. */
type Checked = PairScore & {
  partition: Partition;
  exact: number;
  names: number;
  siteNames: number;
  titleCopies: number;
};

/**
 * Runs every one of `windows` (E8's, unless given) `runs` times with one variant and scores the replies.
 * Scores cover the replies that checked out; the others are counted and
 * their problems listed.
 */
export async function scoreVariant(
  variant: Variant,
  runs: number,
  generate: (request: GroupingRequest) => Promise<GroupingReply>,
  progress: (message: string) => void = () => {},
  windows: readonly TestWindow[] = WINDOWS,
) {
  const perWindow: Record<string, unknown> = {};
  const checked: Checked[] = [];
  const agreements: number[] = [];
  const replies: RunResult[] = [];
  let keyGroups = 0;
  // A variant that no longer fits the shipped prompt stops the run here, not one reply at a time.
  applyVariant(variant, groupingPrompt([]));
  for (const window of windows) {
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
      // One entry per run, null for a run that didn't check out.
      f1: scored.map((score) => score?.f1 ?? null),
      groups: results.map((result) => result.groups?.length ?? null),
      consistency: agreement,
      keyGroups: key.length,
      names: [...new Set(groups.flat().map((group) => group.name))],
      firstChecked: groups[0]?.map(describeGroup) ?? null,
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
      // The same with each run that didn't check out as 0, so failing on hard windows doesn't raise the score.
      f1AllRuns: checked.reduce((sum, score) => sum + score.f1, 0) / (runs * windows.length),
      precision: mean(checked.map((score) => score.precision)),
      recall: mean(checked.map((score) => score.recall)),
      consistency: mean(agreements),
      valid: `${checked.length}/${runs * windows.length}`,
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
