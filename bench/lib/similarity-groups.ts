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

/** Asks the chat model to name groups that are already made: one short name each. */
export function namingPrompt(groups: readonly (readonly string[])[]): ChatMessage[] {
  const lists = groups.map((titles, i) => `Group ${i + 1}:\n${titles.map((t) => `- ${cut(t, 80)}`).join("\n")}`);
  return [
    {
      role: "system",
      content:
        "Name each group of browser tabs in one to three plain words for what its tabs are about, " +
        "such as Kitchen remodel or Learning piano, not for a website or store. " +
        'Reply with JSON only, one name per group in order, in this shape: {"names":["Name of group 1","Name of group 2"]}',
    },
    { role: "user", content: lists.join("\n\n") },
  ];
}

export const namingSchema = (count: number): string =>
  JSON.stringify({
    type: "object",
    properties: {
      names: {
        type: "array",
        minItems: count,
        maxItems: count,
        items: { type: "string", minLength: 1, maxLength: MAX_NAME_CHARS },
      },
    },
    required: ["names"],
    additionalProperties: false,
  });

/** Room for every name at its longest. */
export const maxTokensForNaming = (count: number) => 32 + count * 24;

/** The names in a reply, or null when it doesn't hold one per group. */
export function parseNames(reply: string, count: number): string[] | null {
  try {
    const { names } = JSON.parse(reply) as { names?: unknown };
    return Array.isArray(names) && names.length === count && names.every((name) => typeof name === "string")
      ? names
      : null;
  } catch {
    return null;
  }
}
