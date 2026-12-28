// groupByTopic(): sorts tabs into named groups by topic. The embedding model
// turns each tab into a vector, code puts the tabs whose vectors point the
// same way together (cluster.ts), and the language model only names the
// groups made. Features call this and never see the models, the prompt or
// the host.
import { EMBED_MAX_TOKENS, EMBEDDER } from "../models";
import type { ChatMessage } from "../runtime/protocol";
import { estimateTokens, flatten, oneLine } from "./budget";
import { cluster, cosineDistances } from "./cluster";
import { embed, generate } from "./host";

/** What the models see of a tab. */
export interface TabItem {
  title: string;
  /** Its address as words, such as "en.wikipedia.org/wiki/Lisbon". */
  address: string;
}

/** Items (by index, from 0) that go together: in a new group with a name, or in an existing one, by its index. */
export type TopicGroup = { items: number[] } & ({ name: string } | { existing: number });

// ---- Which tabs go together ----

const MAX_TITLE_CHARS = 120;
const MAX_ADDRESS_BYTES = 80;
/**
 * Room for the tab in the embedding model's longest text. A token covers at
 * least one byte in any script, so a text this many bytes long always fits,
 * without a tokenizer to count with.
 */
const MAX_TAB_BYTES = EMBED_MAX_TOKENS - estimateTokens(EMBEDDER.instruction);

const encoder = new TextEncoder();
/** Text on one line, cut to `maxBytes` of UTF-8 without splitting a character. */
function cutBytes(text: string, maxBytes: number): string {
  const line = flatten(text);
  // encodeInto stops before a character that doesn't fit.
  const { read } = encoder.encodeInto(line, new Uint8Array(maxBytes));
  return line.slice(0, read);
}
/** As oneLine(), but with no "…" where it cuts, so the models see only the tab's own words. */
const cutChars = (text: string, max: number) => [...flatten(text)].slice(0, max).join("");

/** The text the embedding model compares a tab by: what to look for, then its title and address. */
export function tabText({ title, address }: TabItem): string {
  const place = cutBytes(address, MAX_ADDRESS_BYTES);
  const room = MAX_TAB_BYTES - encoder.encode(place).length - 1;
  return `${EMBEDDER.instruction}${cutBytes(cutChars(title, MAX_TITLE_CHARS), room)} ${place}`;
}

// ---- Names ----

export const MAX_NAME_CHARS = 40;
const MAX_NAMED_TITLE_CHARS = 80;
/** A group's first titles say enough to name it. */
const MAX_NAMED_TITLES = 20;
/** Room for a name at its longest. */
export const MAX_NAMING_TOKENS = 64;

/**
 * Asks for the name of one group. One group a request: asked for several
 * names at once, a small model gives some of them to the wrong group.
 */
export const namingPrompt = (titles: readonly string[]): ChatMessage[] => [
  {
    role: "system",
    content:
      "Name this group of browser tabs in one to three words for what its tabs are about, " +
      "such as Lisbon trip or Kitchen shopping, not for the website they are on. " +
      'Reply with JSON only, in this shape: {"name":"Short name"}',
  },
  {
    role: "user",
    content: titles
      .slice(0, MAX_NAMED_TITLES)
      .map((title) => `- ${cutChars(title, MAX_NAMED_TITLE_CHARS) || "Untitled"}`)
      .join("\n"),
  },
];

export const NAMING_SCHEMA = JSON.stringify({
  type: "object",
  properties: { name: { type: "string", minLength: 1, maxLength: MAX_NAME_CHARS } },
  required: ["name"],
  additionalProperties: false,
});

/** The name in a reply, or undefined when it doesn't hold one. */
export function parseName(reply: string): string | undefined {
  try {
    const name = (JSON.parse(reply) as { name?: unknown } | null)?.name;
    return (typeof name === "string" && oneLine(name, MAX_NAME_CHARS)) || undefined;
  } catch {
    return undefined;
  }
}

/** A name for a group of tabs with these titles, or undefined when two replies hold none. The second try has some randomness, so it can differ. */
async function nameGroup(titles: readonly string[], family: string): Promise<string | undefined> {
  const messages = namingPrompt(titles);
  for (const temperature of [0, 0.7]) {
    const request = generate(
      { family, priority: "user", messages, maxTokens: MAX_NAMING_TOKENS, temperature, jsonSchema: NAMING_SCHEMA },
      {
        // A download started meanwhile: go on with the groups named so far rather than wait for it.
        onLoading: (fraction) => {
          if (fraction === undefined) request.cancel();
        },
      },
    );
    const { text } = await request.result;
    // Verbose level, hidden unless asked for: the tabs and the reply, for judging the groups and names.
    console.debug("Nook: naming a tab group", { tabs: messages[1]?.content, reply: text });
    const name = parseName(text);
    if (name) return name;
    console.warn("Nook: the model's name for a tab group didn't check out", text);
  }
  return undefined;
}

// ---- Both ----

/**
 * Groups `items` by topic. `existing` has the tabs of each group already in
 * the window: an item close to those joins that group, and existing groups
 * never join each other. An item close to no other is in no returned group,
 * nor are the items of a group that got no name. When the host fails while
 * naming, the groups found so far stand if one of them got a name. Otherwise
 * throws TaskError, "not-downloaded" when either model is missing.
 */
export async function groupByTopic(
  items: readonly TabItem[],
  existing: readonly (readonly TabItem[])[],
  { family }: { family: string },
): Promise<TopicGroup[]> {
  const vectors = await embed([...items, ...existing.flat()].map(tabText));
  // Each existing group's tabs, as indexes into the vectors: they come after the items, group by group.
  let next = items.length;
  const seeds = existing.map((tabs) => tabs.map(() => next++));
  const groups: TopicGroup[] = [];
  let failure: unknown;
  for (const { items: members, seed } of cluster(cosineDistances(vectors), EMBEDDER.cutoff, seeds)) {
    const moving = members.filter((i) => i < items.length);
    if (seed !== undefined) {
      if (moving.length > 0) groups.push({ existing: seed, items: moving });
    } else if (moving.length >= 2 && failure === undefined) {
      try {
        const name = await nameGroup(
          moving.map((i) => items[i]?.title ?? ""),
          family,
        );
        if (name) groups.push({ name, items: moving });
      } catch (error) {
        failure = error;
      }
    }
  }
  if (failure !== undefined) {
    if (!groups.some((group) => "name" in group)) throw failure;
    console.warn("Nook: naming the tab groups failed, so only those found so far are made", failure);
  }
  return groups;
}
