// groupByTopic(): asks the model to sort tabs into named groups by topic, with
// the reply held to a JSON schema, and checks the answer. Features call this
// and never see the model, the prompt or the host.
import { CONTEXT_WINDOW } from "../models";
import type { ChatMessage } from "../runtime/protocol";
import { hostClient, TaskError, toTaskError } from "./host";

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

/**
 * Most items one request takes: the most for which maxTokensForGrouping
 * still leaves room for every item in a group of its own (64 + 32 × 94 =
 * 3072). Fewer go when long lines would not fit the context window (see
 * itemsThatFit).
 */
export const MAX_ITEMS = 94;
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

// The end-to-end tests' fake engine (tests/e2e/fake-engine.ts) reads these lines, so keep the two in step.
// One tab a line: a line standing for several tabs led the model to repeat its number once per tab.
function itemLine(item: TabItem, n: number): string {
  const title = oneLine(item.title, MAX_TITLE_CHARS) || "Untitled";
  return `${n}. ${title} (${oneLine(item.address, MAX_ADDRESS_CHARS)})`;
}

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
 * A cautious guess at a text's token count, with no tokenizer to hand: a
 * token for every two ASCII characters (English runs nearer four, but ids in
 * addresses split finely), one for each other character in the Basic
 * Multilingual Plane (accented, Cyrillic and CJK text often take one each),
 * and two for anything past it, such as emoji.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 128) ascii++;
    else other += code > 0xffff ? 2 : 1;
  }
  return Math.ceil(ascii / 2) + other;
}

/** Room left in the window for the chat template and the guess being low. */
const CONTEXT_MARGIN = 512;

/**
 * How many of `items`, from the first, one request can take, at most
 * MAX_ITEMS: the prompt and the longest reply for that many must fit the
 * context window. Short lines all fit; long titles and addresses, above all
 * in scripts that take a token a character, can make it fewer.
 */
export function itemsThatFit(items: readonly TabItem[], existing: readonly string[]): number {
  let used = groupingPrompt([], existing).reduce((sum, message) => sum + estimateTokens(message.content), 0);
  const limit = CONTEXT_WINDOW - CONTEXT_MARGIN;
  const count = Math.min(items.length, MAX_ITEMS);
  for (let n = 1; n <= count; n++) {
    used += estimateTokens(itemLine(items[n - 1] as TabItem, n)) + 1;
    if (used + maxTokensForGrouping(n) > limit) return n - 1;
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
export const maxTokensForGrouping = (count: number) => Math.min(3072, 64 + count * 32);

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

export interface GroupByTopicOptions {
  family: string;
}

/**
 * Groups `items` by topic. `existing` names the groups already in the
 * window, which the model may add to. Only the first items that fit one
 * request (itemsThatFit) are asked about; like any item the model leaves
 * out, the rest are in no returned group. A reply that doesn't
 * check out is asked for once more, with some randomness so it can differ;
 * a second failure throws TaskError, as does any host failure.
 */
export async function groupByTopic(
  items: readonly TabItem[],
  existing: readonly string[],
  options: GroupByTopicOptions,
): Promise<TopicGroup[]> {
  const count = itemsThatFit(items, existing);
  const messages = groupingPrompt(items.slice(0, count), existing);
  const jsonSchema = groupingSchema(count);
  let problem = "";
  for (const temperature of [0, 0.7]) {
    let reply = "";
    const request = hostClient().request(
      {
        type: "generate",
        request: {
          family: options.family,
          priority: "user",
          messages,
          maxTokens: maxTokensForGrouping(count),
          temperature,
          jsonSchema,
        },
      },
      {
        onDelta: (delta) => {
          reply += delta;
        },
        onRestart: () => {
          reply = "";
        },
      },
    );
    const { finishReason } = await request.result.catch((error: unknown) => {
      throw toTaskError(error);
    });
    const result = checkReply(reply, finishReason, count, existing);
    // Verbose level, hidden unless asked for: the prompt and reply, for judging the model's groupings.
    console.debug("Nook: tab grouping", { prompt: messages[1]?.content, reply });
    if (Array.isArray(result)) return result;
    problem = result.problem;
    console.warn(`Nook: the model's tab grouping didn't check out (${problem})`, reply);
  }
  throw new TaskError(`The model's grouping didn't check out (${problem})`);
}
