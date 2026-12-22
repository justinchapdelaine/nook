// Grouping tabs by similarity (E12): an embedding model turns each tab into a vector, code groups
// the vectors that point the same way, and the chat model only names the groups. Pure, so the unit
// tests run it in Node.
import { MAX_NAME_CHARS } from "../../extension/core/tasks/group-tabs";
import type { GroupCandidate } from "../../extension/features/tabs/group-by-site";
import { NO_GROUP } from "../../extension/features/tabs/group-by-site";
import { prepareTopics } from "../../extension/features/tabs/group-by-topic";
import type { Linkage } from "./cluster";
import { cluster } from "./cluster";
import type { WindowTab } from "./fixtures";
import type { Partition } from "./grouping-quality";
import type { ChatMessage } from "./protocol";

/** What Harrier is told to compare the tabs by. It was trained on instructions in this shape. */
const INSTRUCTION = "Instruct: Identify the topic of the browser tab\nQuery: ";
// Well inside the model library's 256 tokens, even in scripts that take a token a character.
const MAX_TITLE_CHARS = 120;
const MAX_ADDRESS_CHARS = 80;
const MAX_NAMED_TITLE_CHARS = 80;
const cut = (text: string, max: number) => [...text.replace(/\s+/g, " ").trim()].slice(0, max).join("");

/** The text embedded for each tab: its title, then its address as Nook's grouping prompt shows it. */
export function tabTexts(tabs: readonly Pick<WindowTab, "title" | "url">[]): string[] {
  const candidates: GroupCandidate[] = tabs.map((tab, id) => ({ id, ...tab, pinned: false, groupId: NO_GROUP }));
  return prepareTopics(candidates, []).items.map(
    (item) => `${INSTRUCTION}${cut(item.title, MAX_TITLE_CHARS)} ${cut(item.address, MAX_ADDRESS_CHARS)}`,
  );
}

/** A way to turn distances into groups. */
export type Grouping = { linkage: Linkage; cutoff: number };

/** Groups of two or more tabs, as Nook makes them; a tab close to no other stays out. */
export const similarityGroups = (distances: number[][], { linkage, cutoff }: Grouping): Partition =>
  cluster(distances, linkage, cutoff).filter((group) => group.length >= 2);

// ---- Names ----

/**
 * Asks the chat model to name one group that is already made, with the rule Nook's grouping prompt
 * has for names. One group a request: asked for several names at once, 2B gave some to the wrong group.
 */
export const namingPrompt = (titles: readonly string[]): ChatMessage[] => [
  {
    role: "system",
    content:
      "Name this group of browser tabs in one to three words for what its tabs are about, " +
      "such as Lisbon trip or Kitchen shopping, not for the website they are on. " +
      'Reply with JSON only, in this shape: {"name":"Short name"}',
  },
  { role: "user", content: titles.map((title) => `- ${cut(title, MAX_NAMED_TITLE_CHARS)}`).join("\n") },
];

export const NAMING_SCHEMA = JSON.stringify({
  type: "object",
  properties: { name: { type: "string", minLength: 1, maxLength: MAX_NAME_CHARS } },
  required: ["name"],
  additionalProperties: false,
});

/** Room for a name at its longest. */
export const MAX_NAMING_TOKENS = 64;

/** The name in a reply, or null when it doesn't hold one. */
export function parseName(reply: string): string | null {
  try {
    const { name } = JSON.parse(reply) as { name?: unknown };
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

export type NamedGroup = { name: string; tabs: number[] };

/** Joins groups that got the same name, as Nook does with the groups its own prompt names. */
export function joinSameNames(groups: readonly NamedGroup[]): NamedGroup[] {
  const byName = new Map<string, NamedGroup>();
  for (const { name, tabs } of groups) {
    const key = name.toLowerCase();
    const same = byName.get(key);
    byName.set(key, { name: same?.name ?? name, tabs: [...(same?.tabs ?? []), ...tabs] });
  }
  return [...byName.values()];
}
