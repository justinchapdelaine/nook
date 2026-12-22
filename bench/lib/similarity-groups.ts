// Grouping tabs by similarity (E12), with the code Nook ships (extension/core/tasks/group-tabs.ts and
// cluster.ts), in the bench's terms: a window's tabs in, groups as tab numbers out. Pure, so the unit
// tests run it in Node.
import { cluster } from "../../extension/core/tasks/cluster";
import { tabText } from "../../extension/core/tasks/group-tabs";
import type { GroupCandidate } from "../../extension/features/tabs/group-by-site";
import { NO_GROUP } from "../../extension/features/tabs/group-by-site";
import { prepareTopics } from "../../extension/features/tabs/group-by-topic";
import type { WindowTab } from "./fixtures";
import type { Partition } from "./grouping-quality";

/** The text Nook embeds for each tab. */
export function tabTexts(tabs: readonly Pick<WindowTab, "title" | "url">[]): string[] {
  const candidates: GroupCandidate[] = tabs.map((tab, id) => ({ id, ...tab, pinned: false, groupId: NO_GROUP }));
  return prepareTopics(candidates, []).items.map(tabText);
}

/** Groups of two or more tabs, as Nook makes them; a tab close to no other stays out. */
export const similarityGroups = (distances: number[][], cutoff: number): Partition =>
  cluster(distances, cutoff).flatMap(({ items }) => (items.length >= 2 ? [items] : []));

export type NamedGroup = { name: string; tabs: number[] };

/** Joins groups that got the same name, as Nook does. */
export function joinSameNames(groups: readonly NamedGroup[]): NamedGroup[] {
  const byName = new Map<string, NamedGroup>();
  for (const { name, tabs } of groups) {
    const key = name.toLowerCase();
    const same = byName.get(key);
    byName.set(key, { name: same?.name ?? name, tabs: [...(same?.tabs ?? []), ...tabs] });
  }
  return [...byName.values()];
}
