// The prompt Nook grouped tabs with up to 0.9: the chat model sorts and names a whole window's tabs
// in one reply, held to a JSON schema. Nook now finds the groups with an embedding model
// (extension/core/tasks/group-tabs.ts); this stays as what E8 and E12 compare that with.
import { estimateTokens, fitsContext, oneLine, promptTokens } from "../../extension/core/tasks/budget";
import type { TabItem } from "../../extension/core/tasks/group-tabs";
import { MAX_NAME_CHARS } from "../../extension/core/tasks/group-tabs";
import type { ChatMessage } from "./protocol";

/** The most tokens Nook asked for in one reply while the chat model translated and grouped tabs. */
export const MAX_OUTPUT_TOKENS = 3072;

/** A group the model made: its name and the indexes (from 0) of the items in it. */
export interface WindowGroup {
  name: string;
  items: number[];
}

/** Reply tokens for the JSON around the groups, and for each item in a group of its own (see maxTokensForGrouping). */
const REPLY_BASE_TOKENS = 64;
const TOKENS_PER_ITEM = 32;

/**
 * Most items one request takes: the most for which maxTokensForGrouping
 * still leaves room for every item in a group of its own. Fewer go when
 * long lines would not fit the context window (see itemsThatFit).
 */
export const MAX_ITEMS = Math.floor((MAX_OUTPUT_TOKENS - REPLY_BASE_TOKENS) / TOKENS_PER_ITEM);
const MAX_TITLE_CHARS = 80;
const MAX_ADDRESS_CHARS = 80;

// One tab a line: a line standing for several tabs led the model to repeat its number once per tab.
function itemLine(item: TabItem, n: number): string {
  const title = oneLine(item.title, MAX_TITLE_CHARS) || "Untitled";
  return `${n}. ${title} (${oneLine(item.address, MAX_ADDRESS_CHARS)})`;
}

export function groupingPrompt(items: readonly TabItem[]): ChatMessage[] {
  const lines = items.map((item, i) => itemLine(item, i + 1));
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
    { role: "user", content: `Tabs:\n${lines.join("\n")}` },
  ];
}

/**
 * How many of `items`, from the first, one request can take, at most
 * MAX_ITEMS: the prompt and the longest reply for that many must fit the
 * context window. Short lines all fit; long titles and addresses, above all
 * in scripts that take a token a character, can make it fewer.
 */
export function itemsThatFit(items: readonly TabItem[]): number {
  let used = promptTokens(groupingPrompt([]));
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
 */
export function parseGrouping(reply: string, count: number): WindowGroup[] | { problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply);
  } catch {
    return { problem: "not JSON" };
  }
  const groups = (parsed as { groups?: unknown } | null)?.groups;
  if (!Array.isArray(groups)) return { problem: "no groups" };
  const used = new Set<number>();
  const result: WindowGroup[] = [];
  for (const group of groups as { name?: unknown; tabs?: unknown }[]) {
    const name = typeof group?.name === "string" ? oneLine(group.name, MAX_NAME_CHARS) : "";
    if (!name) return { problem: "a group without a name" };
    if (!Array.isArray(group.tabs)) return { problem: `${name} has no tabs` };
    const items: number[] = [];
    for (const n of group.tabs) {
      if (!Number.isInteger(n) || n < 1 || n > count) return { problem: `unknown tab ${String(n)}` };
      if (used.has(n)) continue;
      used.add(n);
      items.push(n - 1);
    }
    if (items.length > 0) result.push({ name, items });
  }
  return result;
}

/** Checks a finished reply as parseGrouping does; one cut off at the length limit never checks out. */
export function checkReply(
  reply: string,
  finishReason: string | null,
  count: number,
): WindowGroup[] | { problem: string } {
  return finishReason === "length" ? { problem: "cut off at the length limit" } : parseGrouping(reply, count);
}
