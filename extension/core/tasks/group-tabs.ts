// groupByTopic(): asks the model to sort tabs into named groups by topic, with
// the reply held to a JSON schema, and checks the answer. Features call this
// and never see the model, the prompt or the host.
import type { ChatMessage } from "../runtime/protocol";
import { estimateTokens, fitsContext, MAX_OUTPUT_TOKENS, promptTokens } from "./budget";
import { generate, TaskError } from "./host";

/** One line of the prompt: one tab. */
export interface TabItem {
  title: string;
  /** Its address as words, such as "en.wikipedia.org/wiki/Lisbon". */
  address: string;
}

/** A group the model made: its name and the indexes (from 0) of the items in it. */
export interface TopicGroup {
  name: string;
  items: number[];
}

/** Reply tokens for the JSON around the groups, and for each item in a group of its own (see maxTokensForGrouping). */
const REPLY_BASE_TOKENS = 64;
const TOKENS_PER_ITEM = 32;

/**
 * Most items one request takes: the most for which maxTokensForGrouping
 * still leaves room for every item in a group of its own. Fewer go when
 * long lines would not fit the context window (see itemsThatFit); the rest
 * go in further requests.
 */
export const MAX_ITEMS = Math.floor((MAX_OUTPUT_TOKENS - REPLY_BASE_TOKENS) / TOKENS_PER_ITEM);
const MAX_TITLE_CHARS = 80;
const MAX_ADDRESS_CHARS = 80;
export const MAX_NAME_CHARS = 40;

/** Text on one line, cut to `max` characters (counted by code point, so an emoji is never split). */
const oneLine = (text: string, max: number) => {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

/** A group name as the prompt shows it and a reply's names come back: on one line, cut to MAX_NAME_CHARS. */
const shortName = (name: string) => oneLine(name, MAX_NAME_CHARS);

// One tab a line: a line standing for several tabs led the model to repeat its number once per tab.
function itemLine(item: TabItem, n: number): string {
  const title = oneLine(item.title, MAX_TITLE_CHARS) || "Untitled";
  return `${n}. ${title} (${oneLine(item.address, MAX_ADDRESS_CHARS)})`;
}

/**
 * The number and title of each item line in a grouping prompt, as itemLine
 * writes them. For the end-to-end tests' fake engine; an address with " ("
 * in it would run into the title, which the tests' addresses don't have.
 */
export const readItemLines = (prompt: string) =>
  [...prompt.matchAll(/^(\d+)\. (.*) \(.*\)$/gm)].map(([, n, title]) => ({ n: Number(n), title: title ?? "" }));

export function groupingPrompt(items: readonly TabItem[], existing: readonly string[]): ChatMessage[] {
  const lines = items.map((item, i) => itemLine(item, i + 1));
  const names = existing.map(shortName).filter(Boolean);
  return [
    {
      role: "system",
      content:
        "You sort browser tabs into groups by topic, such as a trip, a project, shopping, news or a subject. " +
        "Each numbered line is one tab: its title, then its address in brackets. " +
        "Put every number in exactly one group, once. Make as few groups as make sense: put a tab with others whenever it is " +
        "related to them, even when the sites differ, and give a tab a group of its own only when it fits nothing else. " +
        "Name each group in one to three words for what its tabs are about, such as Lisbon trip or Kitchen shopping, " +
        "not for the website they are on. To add tabs to an existing group, use its name exactly. " +
        'Reply with JSON only, in this shape: {"groups":[{"name":"Short name","tabs":[1,2]}]}',
    },
    {
      role: "user",
      content: `${names.length > 0 ? `Existing groups: ${names.join(", ")}\n\n` : ""}Tabs:\n${lines.join("\n")}`,
    },
  ];
}

/**
 * How many of `items`, from the first, one request can take, at most
 * MAX_ITEMS: the prompt and the longest reply for that many must fit the
 * context window. Short lines all fit; long titles and addresses, above all
 * in scripts that take a token a character, can make it fewer.
 */
export function itemsThatFit(items: readonly TabItem[], existing: readonly string[]): number {
  let used = promptTokens(groupingPrompt([], existing));
  const count = Math.min(items.length, MAX_ITEMS);
  for (let n = 1; n <= count; n++) {
    used += estimateTokens(itemLine(items[n - 1] as TabItem, n)) + 1;
    if (!fitsContext(used, maxTokensForGrouping(n))) return n - 1;
  }
  return count;
}

/**
 * The reply's JSON schema: groups with a name and line numbers from 1 to
 * `count`. The caps on groups and numbers stop a small model that starts
 * repeating groups from running on until the token limit cuts the reply off.
 */
export function groupingSchema(count: number): string {
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  return JSON.stringify({
    type: "object",
    properties: {
      groups: {
        type: "array",
        maxItems: count,
        items: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: MAX_NAME_CHARS },
            tabs: { type: "array", maxItems: count, items: { type: "integer", enum: numbers } },
          },
          required: ["name", "tabs"],
          additionalProperties: false,
        },
      },
    },
    required: ["groups"],
    additionalProperties: false,
  });
}

/**
 * Enough tokens for every item in a group of its own, which is the longest
 * sensible reply, even when the model spreads the JSON over indented lines
 * (the grammar allows whitespace between elements). itemsThatFit keeps the
 * prompt small enough to leave this much room.
 */
export const maxTokensForGrouping = (count: number) =>
  Math.min(MAX_OUTPUT_TOKENS, REPLY_BASE_TOKENS + count * TOKENS_PER_ITEM);

/**
 * Checks a reply and turns it into groups, or returns why it doesn't check
 * out. Every name must be non-empty and every number known. A number the
 * reply leaves out is fine: that item stays where it was. A number in two
 * groups stays in the first; small models often repeat one, and throwing the
 * whole answer away for it lost good groupings.
 * A name that matches an existing group as the prompt showed it (ignoring
 * case) comes back as that group's full title.
 */
export function parseGrouping(
  reply: string,
  count: number,
  existing: readonly string[] = [],
): TopicGroup[] | { problem: string } {
  const key = (name: string) => shortName(name).toLowerCase();
  // Two titles that look the same once shortened both map to the first.
  const titles = new Map(existing.toReversed().map((title) => [key(title), title]));
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply);
  } catch {
    return { problem: "not JSON" };
  }
  const groups = (parsed as { groups?: unknown } | null)?.groups;
  if (!Array.isArray(groups)) return { problem: "no groups" };
  const used = new Set<number>();
  const result: TopicGroup[] = [];
  for (const group of groups as { name?: unknown; tabs?: unknown }[]) {
    const name = typeof group?.name === "string" ? shortName(group.name) : "";
    if (!name) return { problem: "a group without a name" };
    if (!Array.isArray(group.tabs)) return { problem: `${name} has no tabs` };
    const items: number[] = [];
    for (const n of group.tabs) {
      if (!Number.isInteger(n) || n < 1 || n > count) return { problem: `unknown tab ${String(n)}` };
      if (used.has(n)) continue;
      used.add(n);
      items.push(n - 1);
    }
    if (items.length > 0) result.push({ name: titles.get(key(name)) ?? name, items });
  }
  return result;
}

/** Checks a finished reply as parseGrouping does; one cut off at the length limit never checks out. */
export function checkReply(
  reply: string,
  finishReason: string | null,
  count: number,
  existing: readonly string[] = [],
): TopicGroup[] | { problem: string } {
  return finishReason === "length" ? { problem: "cut off at the length limit" } : parseGrouping(reply, count, existing);
}

/**
 * Groups `items` by topic. `existing` names the groups already in the
 * window, which the model may add to. Items go in as many requests as it
 * takes, each with the first items that fit (itemsThatFit); a later request
 * also names the groups the earlier ones made, so it can add to them. An
 * item the model leaves out is in no returned group. A reply that doesn't
 * check out is asked for once more, with some randomness so it can differ.
 * When the first request fails anyway, or the host does, this throws
 * TaskError; a later request that fails that way ends the asking, and the
 * groups so far are returned.
 */
export async function groupByTopic(
  items: readonly TabItem[],
  existing: readonly string[],
  options: { family: string },
): Promise<TopicGroup[]> {
  const groups: TopicGroup[] = [];
  const names = [...existing];
  for (let start = 0; start < items.length; ) {
    const count = itemsThatFit(items.slice(start), names);
    // Only when the group names alone fill the context window.
    if (count === 0) break;
    let batch: TopicGroup[];
    try {
      batch = await askForGroups(items.slice(start, start + count), names, options.family);
    } catch (error) {
      if (start === 0 || !(error instanceof TaskError)) throw error;
      console.warn("Nook: tab grouping stopped early, so some tabs stay where they are", error);
      break;
    }
    for (const group of batch) {
      groups.push({ name: group.name, items: group.items.map((i) => i + start) });
      if (!names.includes(group.name)) names.push(group.name);
    }
    start += count;
  }
  return groups;
}

/** One request: groups for `items`, which all fit it. Throws TaskError when two replies don't check out. */
async function askForGroups(items: readonly TabItem[], existing: readonly string[], family: string) {
  const count = items.length;
  const messages = groupingPrompt(items, existing);
  const jsonSchema = groupingSchema(count);
  let problem = "";
  for (const temperature of [0, 0.7]) {
    const reply = await generate({
      family,
      priority: "user",
      messages,
      maxTokens: maxTokensForGrouping(count),
      temperature,
      jsonSchema,
    }).result;
    const result = checkReply(reply.text, reply.finishReason, count, existing);
    // Verbose level, hidden unless asked for: the prompt and reply, for judging the model's groupings.
    console.debug("Nook: tab grouping", { prompt: messages[1]?.content, reply: reply.text });
    if (Array.isArray(result)) return result;
    problem = result.problem;
    console.warn(`Nook: the model's tab grouping didn't check out (${problem})`, reply.text);
  }
  throw new TaskError(`The model's grouping didn't check out (${problem})`);
}
