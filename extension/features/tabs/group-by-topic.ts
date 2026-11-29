// Group by topic with the model. Pure, so it runs in Node tests; the caller
// asks the model in between the two steps.
//
// 1. prepareTopics() makes one numbered item per ungrouped tab: its title and
//    its address. Like Chrome's and Edge's tab organizers, the model sees each
//    tab on its own and decides what goes together.
// 2. The model puts items into named groups (groupByTopic in core/tasks/group-tabs.ts).
// 3. planTopicGroups() turns that answer into groups to make or add to.
import type { TabItem, TopicGroup } from "../../core/tasks/group-tabs";
import type { ExistingGroup, GroupCandidate, PlannedGroup } from "./group-by-site";
import { bigEnough, colorFor, isMovable } from "./group-by-site";
import { pageAddress } from "./urls";

/** An item for the model, with the tab it stands for. */
export interface TopicItem extends TabItem {
  tabId: number;
}

export interface PreparedTopics {
  /** What the model is asked to place: every tab that may move, in window order. */
  items: TopicItem[];
  /** Titles of the window's named groups, which the model may add to. */
  existing: string[];
}

export function prepareTopics(tabs: readonly GroupCandidate[], groups: readonly ExistingGroup[]): PreparedTopics {
  const existing = groups.flatMap((group) => (group.title?.trim() ? [group.title.trim()] : []));
  const items = tabs.filter(isMovable).map((tab) => ({
    title: tab.title ?? "",
    // A file has no address worth showing.
    address: pageAddress(tab.url) || "file",
    tabId: tab.id,
  }));
  return { items, existing };
}

/** Whether the model has anything to do: two tabs to sort, or one to add to a group. */
export function worthAsking({ items, existing }: PreparedTopics): boolean {
  return items.length >= 2 || (items.length === 1 && existing.length > 0);
}

/**
 * Turns the model's groups into a plan. Groups with the same name become
 * one. A name that is an existing group's title (groupByTopic gives back the
 * full title when the model named one) adds the tabs to it; otherwise a
 * group with two or more tabs is made, and a lone tab stays where it is, as
 * does a tab the model left out.
 */
export function planTopicGroups(
  prepared: PreparedTopics,
  topics: readonly TopicGroup[],
  groups: readonly ExistingGroup[],
): PlannedGroup[] {
  const key = (name: string) => name.trim().toLowerCase();
  const byName = new Map<string, { name: string; tabIds: number[] }>();
  for (const topic of topics) {
    const entry = byName.get(key(topic.name)) ?? { name: topic.name, tabIds: [] };
    byName.set(key(topic.name), entry);
    for (const index of topic.items) {
      const item = prepared.items[index];
      if (item) entry.tabIds.push(item.tabId);
    }
  }
  const plan: PlannedGroup[] = [];
  for (const { name: title, tabIds } of byName.values()) {
    const groupId = groups.find((group) => group.title?.trim() === title)?.id;
    if (bigEnough(tabIds, groupId)) plan.push({ title, color: colorFor(title), tabIds, groupId });
  }
  return plan;
}
