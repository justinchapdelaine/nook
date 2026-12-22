// Group by topic with the models. Pure, so it runs in Node tests; the caller
// asks the models in between the two steps.
//
// 1. prepareTopics() makes one item per ungrouped tab, its title and its
//    address, and the same for the tabs of each group already there.
// 2. The models put items into named or existing groups (groupByTopic in core/tasks/group-tabs.ts).
// 3. planTopicGroups() turns that answer into groups to make or add to.
import type { TabItem, TopicGroup } from "../../core/tasks/group-tabs";
import type { ExistingGroup, GroupCandidate, PlannedGroup } from "./group-by-site";
import { bigEnough, colorFor, isMovable } from "./group-by-site";
import { isWebUrl, pageAddress } from "./urls";

/** An item for the models, with the tab it stands for. */
export interface TopicItem extends TabItem {
  tabId: number;
}

/** A group in the window, with what the models compare new tabs with: its web and file pages. */
export interface TopicTarget {
  groupId: number;
  title: string;
  tabs: TabItem[];
}

export interface PreparedTopics {
  /** What the models are asked to place: every tab that may move, in window order. */
  items: TopicItem[];
  /** The window's groups, named or not. A new tab can join one by its tabs, or by its name when it has none to compare with. */
  existing: TopicTarget[];
}

const itemOf = ({ title = "", url }: { title?: string; url: string }): TabItem => ({
  title,
  // A file has no address worth showing.
  address: pageAddress(url) || "file",
});

export function prepareTopics(tabs: readonly GroupCandidate[], groups: readonly ExistingGroup[]): PreparedTopics {
  const items = tabs.filter(isMovable).map((tab) => ({ ...itemOf(tab), tabId: tab.id }));
  const existing = groups.map((group) => ({
    groupId: group.id,
    title: group.title?.trim() ?? "",
    tabs: tabs.flatMap(({ groupId, title, url }) =>
      groupId === group.id && isWebUrl(url) ? [itemOf({ title, url })] : [],
    ),
  }));
  return { items, existing };
}

/** Whether the models have anything to do: two tabs to sort, or one to add to a group. */
export function worthAsking({ items, existing }: PreparedTopics): boolean {
  return items.length >= 2 || (items.length === 1 && existing.some(({ tabs }) => tabs.length > 0));
}

/**
 * Turns the models' groups into a plan. Groups with the same name (ignoring
 * case) become one, and a group named as an existing one is adds its tabs to
 * it, so a window never gets two groups that look the same. A tab in none of
 * them stays where it is.
 */
export function planTopicGroups({ items, existing }: PreparedTopics, topics: readonly TopicGroup[]): PlannedGroup[] {
  const key = (name: string) => name.trim().toLowerCase();
  const plan = new Map<TopicTarget | string, PlannedGroup>();
  for (const topic of topics) {
    const target =
      "name" in topic ? existing.find(({ title }) => key(title) === key(topic.name)) : existing[topic.existing];
    const title = target?.title ?? ("name" in topic ? topic.name : "");
    const id = target ?? key(title);
    const group = plan.get(id) ?? { title, color: colorFor(title), tabIds: [], groupId: target?.groupId };
    plan.set(id, group);
    group.tabIds.push(...topic.items.flatMap((i) => items[i]?.tabId ?? []));
  }
  return [...plan.values()].filter(({ tabIds, groupId }) => bigEnough(tabIds, groupId));
}
