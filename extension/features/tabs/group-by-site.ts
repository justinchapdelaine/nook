// What grouping shares, by site or by topic: the tab and group shapes, which
// tabs may move and group colours. Also grouping by site, the rule used when
// there is no model. Pure, so it runs in Node tests; the caller passes in the
// registrable-domain lookup.
import { isWebUrl } from "./urls";

export type GroupColor = `${chrome.tabGroups.Color}`;
export const GROUP_COLORS: readonly GroupColor[] = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

/** The `groupId` of a tab in no group (chrome.tabGroups.TAB_GROUP_ID_NONE, kept here so this file needs no browser). */
export const NO_GROUP = -1;

/** The parts of a tab the grouping reads. `groupId` is NO_GROUP for a tab in no group. */
export interface GroupCandidate {
  id: number;
  url?: string;
  /** The page title, which grouping by topic reads. */
  title?: string;
  pinned: boolean;
  groupId: number;
}

/** An existing group in the window. */
export interface ExistingGroup {
  id: number;
  title?: string;
}

/** One group to create (no `groupId`) or to add tabs to. `color` is only used for a new group. */
export interface PlannedGroup {
  title: string;
  color: GroupColor;
  tabIds: number[];
  groupId?: number;
}

/** Whether grouping may move a tab: an unpinned web or file page in no group. */
export function isMovable<T extends GroupCandidate>(tab: T): tab is T & { url: string } {
  return !tab.pinned && tab.groupId === NO_GROUP && isWebUrl(tab.url);
}

/** The site a web or file page belongs to, as group titles name it: its registrable domain, or "Files". */
function siteLabel(url: string, siteOf: (hostname: string) => string): string {
  const parsed = new URL(url);
  return parsed.protocol === "file:" ? "Files" : siteOf(parsed.hostname);
}

/** A stable colour per group title, so a group keeps its colour from one run to the next. */
export function colorFor(title: string): GroupColor {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return GROUP_COLORS[hash % GROUP_COLORS.length] as GroupColor;
}

/** Whether a planned group is worth making: one tab is enough to add to an existing group, a new one needs two. */
export function bigEnough(tabIds: readonly number[], groupId: number | undefined): boolean {
  return tabIds.length >= (groupId === undefined ? 2 : 1);
}

/**
 * Plans groups by registrable domain (`news.bbc.co.uk` and `www.bbc.co.uk`
 * both become `bbc.co.uk`). Only tabs in no group move, so groups the user
 * made stay as they are. A site's tabs join an existing group with the site's
 * name as its title, else a new group is made when the site has two or more
 * tabs. Pinned tabs and browser pages stay put.
 */
export function planSiteGroups(
  tabs: readonly GroupCandidate[],
  groups: readonly ExistingGroup[],
  siteOf: (hostname: string) => string,
): PlannedGroup[] {
  const movable = tabs.filter(isMovable);
  const bySite = Map.groupBy(movable, (tab) => siteLabel(tab.url, siteOf));
  const plan: PlannedGroup[] = [];
  for (const [title, siteTabs] of bySite) {
    const tabIds = siteTabs.map((tab) => tab.id);
    const groupId = groups.find((group) => group.title === title)?.id;
    if (bigEnough(tabIds, groupId)) plan.push({ title, color: colorFor(title), tabIds, groupId });
  }
  return plan;
}
