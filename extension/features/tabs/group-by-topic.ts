// Group by topic with the model. Pure, so it runs in Node tests; the caller
// asks the model in between the two steps.
//
// 1. prepareTopics() makes one numbered item per ungrouped tab: its title and
//    its address. Like Chrome's and Edge's tab organizers, the model sees each
//    tab on its own and decides what goes together.
// 2. The model puts items into named groups (groupByTopic in core/tasks/group-tabs.ts).
// 3. planTopicGroups() turns that answer into groups to make or add to.
import type { TabItem, TopicGroup } from "../../core/tasks/group-tabs";
import { itemsThatFit } from "../../core/tasks/group-tabs";
import type { ExistingGroup, GroupCandidate, PlannedGroup } from "./group-by-site";
import { colorFor, isMovable, siteLabel } from "./group-by-site";
import { pageAddress } from "./urls";

/** An item for the model, with the tab it stands for. */
export interface TopicItem extends TabItem {
  tabId: number;
}

export interface PreparedTopics {
  /** What the model is asked to place, as many as fit one request, in window order. */
  items: TopicItem[];
  /** Titles of the window's named groups, which the model may add to. */
  existing: string[];
}

export function prepareTopics(
  tabs: readonly GroupCandidate[],
  groups: readonly ExistingGroup[],
  siteOf: (hostname: string) => string,
): PreparedTopics {
  const existing = groups.flatMap((group) => (group.title?.trim() ? [group.title.trim()] : []));
  const items = tabs.filter(isMovable).map((tab) => ({
    title: tab.title ?? "",
    // A file has no address worth showing; its site label says it is a file.
    address: pageAddress(tab.url) || siteLabel(tab.url, siteOf),
    tabId: tab.id,
  }));
  // Tabs past what one request holds stay where they are.
  items.splice(itemsThatFit(items, existing));
  return { items, existing };
}

/** Whether the model has anything to do: two tabs to sort, or one to add to a group. */
export function worthAsking({ items, existing }: PreparedTopics): boolean {
  return items.length >= 2 || (items.length === 1 && existing.length > 0);
}

/**
 * Turns the model's groups into a plan. Groups with the same name become
 * one. A name that matches an existing group (ignoring case) adds the tabs
 * to it; otherwise a group with two or more tabs is made, and a lone tab
 * stays where it is, as does a tab the model left out.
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
  for (const [name, { name: title, tabIds }] of byName) {
    const existing = groups.find((group) => key(group.title ?? "") === name);
    if (existing && tabIds.length > 0)
      plan.push({ title: existing.title ?? title, color: colorFor(title), tabIds, groupId: existing.id });
    else if (tabIds.length >= 2) plan.push({ title, color: colorFor(title), tabIds });
  }
  return plan;
}
