// The tab tools, applied to a window with the tabs and tabGroups APIs.
// The decisions are made by the pure planners beside this file and, for
// grouping by topic, the model; this file reads the window, saves the undo
// record, then makes the change.

import type { GroupedBy } from "../../core/messages";
import { getSettings } from "../../core/settings";
import type { TopicGroup } from "../../core/tasks/group-tabs";
import { groupByTopic } from "../../core/tasks/group-tabs";
import { TaskError } from "../../core/tasks/host";
import { findDuplicates } from "./duplicates";
import type { PlannedGroup } from "./group-by-site";
import { bigEnough, isMovable, NO_GROUP, planSiteGroups } from "./group-by-site";
import type { PreparedTopics } from "./group-by-topic";
import { planTopicGroups, prepareTopics, worthAsking } from "./group-by-topic";
import type { ClosedTab, RecentTab, UndoRecord } from "./undo";
import { findOwnEntries, indexAfterLeftNeighbour, saveUndo, takeUndo } from "./undo";

/** The registrable domain for display, or the hostname when there is none (localhost, intranet names, IPs). */
function siteOf(hostname: string): string {
  return chrome.publicSuffix.getDomain(hostname, { allowIPAddress: true, encoding: "display" }) ?? hostname;
}

/**
 * Groups the window's ungrouped tabs: by topic with the model when one is
 * downloaded, else by site. `onAsking` is called before the model is asked,
 * which takes a few seconds. Returns how many tabs moved, and how.
 */
export async function groupTabs(windowId: number, onAsking: () => void): Promise<{ count: number; by: GroupedBy }> {
  let window = await readWindow(windowId);
  const prepared = prepareTopics(window.tabs, window.groups);
  if (worthAsking(prepared)) {
    const topics = await askForTopics(prepared, onAsking);
    const plan = topics ? planTopicGroups(prepared, topics, window.groups) : [];
    // A plan that moves nothing (every tab alone or left out) falls back to sites too, so a press always groups what it can.
    if (plan.length > 0) return { count: await applyPlan(windowId, plan), by: "topic" };
    // Asking can take a while; group by site from the window as it is now, tabs and groups made meanwhile included.
    window = await readWindow(windowId);
  }
  return { count: await applyPlan(windowId, planSiteGroups(window.tabs, window.groups, siteOf)), by: "site" };
}

async function readWindow(windowId: number) {
  const [tabs, groups] = await Promise.all([chrome.tabs.query({ windowId }), chrome.tabGroups.query({ windowId })]);
  return { tabs: tabs.filter((t): t is chrome.tabs.Tab & { id: number } => t.id !== undefined), groups };
}

/** The model's groups, or undefined when it can't give any, so the rules decide alone. */
async function askForTopics(prepared: PreparedTopics, onAsking: () => void): Promise<TopicGroup[] | undefined> {
  onAsking();
  try {
    const { model } = await getSettings();
    return await groupByTopic(prepared.items, prepared.existing, { family: model });
  } catch (error) {
    // With no model downloaded or no WebGPU, grouping by site is the expected result, not a failure.
    const reason = error instanceof TaskError ? error.reason : undefined;
    if (reason !== "not-downloaded" && reason !== "no-webgpu")
      console.warn("Nook: grouping by topic failed, so grouping by site", error);
    return undefined;
  }
}

/**
 * Makes the planned groups. The window is read again first, since asking the
 * model takes a while: tabs closed, pinned or grouped since then are left
 * out, and a group to add to that has gone is made again. Each group is its
 * own step, so one that fails (say, a tab closed a moment ago) doesn't stop
 * the others. Returns how many tabs moved.
 */
async function applyPlan(windowId: number, plan: PlannedGroup[]): Promise<number> {
  const { tabs, groups } = await readWindow(windowId);
  const free = new Set(tabs.filter(isMovable).map((t) => t.id));
  const live = new Set(groups.map((g) => g.id));
  const steps = plan.flatMap((group) => {
    const tabIds = group.tabIds.filter((id) => free.has(id));
    const groupId = group.groupId !== undefined && live.has(group.groupId) ? group.groupId : undefined;
    return bigEnough(tabIds, groupId) ? [{ ...group, tabIds, groupId }] : [];
  });
  const moving = new Set(steps.flatMap((group) => group.tabIds));
  const order = tabs.map((t) => t.id);
  let moved = 0;
  for (const group of steps) {
    const tabIds = group.tabIds as [number, ...number[]];
    let groupId: number;
    try {
      groupId = await chrome.tabs.group(
        group.groupId !== undefined ? { groupId: group.groupId, tabIds } : { tabIds, createProperties: { windowId } },
      );
    } catch (error) {
      console.warn(`Nook: couldn't make the ${group.title} group, so its tabs stay where they are`, error);
      continue;
    }
    // Saved once the first tabs have moved: a grouping that fails at once
    // keeps the previous undo, and one that stops halfway can still be undone.
    if (moved === 0) await saveUndo({ kind: "group", windowId, order, tabs: order.filter((id) => moving.has(id)) });
    moved += tabIds.length;
    if (group.groupId === undefined) {
      await chrome.tabGroups
        .update(groupId, { title: group.title, color: group.color })
        .catch((error: unknown) => console.warn(`Nook: couldn't name the ${group.title} group`, error));
    }
  }
  return moved;
}

/** Closes tabs that show the same page as another tab in the window. Returns how many closed. */
export async function closeDuplicates(windowId: number): Promise<number> {
  const tabs = await chrome.tabs.query({ windowId });
  const ids = findDuplicates(
    tabs.flatMap((t) => (t.id === undefined ? [] : [{ id: t.id, url: t.url, active: t.active, pinned: t.pinned }])),
  );
  if (ids.length === 0) return 0;
  const closing = new Set(ids);
  const [recent, groups] = await Promise.all([recentlyClosedTabs(), chrome.tabGroups.query({ windowId })]);
  const targets: { id: number; tab: ClosedTab }[] = tabs.flatMap((t) => {
    if (t.id === undefined || !t.url || !closing.has(t.id)) return [];
    const group = groups.find((g) => g.id === t.groupId);
    return [
      {
        id: t.id,
        tab: {
          id: t.id,
          url: t.url,
          groupId: t.groupId,
          ...(group && { group: { title: group.title, color: group.color } }),
        },
      },
    ];
  });
  // One remove per tab: a single call with every id stops at the first tab
  // that is already gone (say, the user closed it first), after closing the
  // ones before it. The record then lists exactly the tabs that closed, so
  // undo can't open copies of tabs that are still open.
  const results = await Promise.allSettled(targets.map(({ id }) => chrome.tabs.remove(id)));
  const closed = targets.filter((_, i) => results[i]?.status === "fulfilled").map(({ tab }) => tab);
  if (closed.length === 0) {
    const failure = results.find((r) => r.status === "rejected");
    if (failure) throw failure.reason;
    return 0;
  }
  // Note which recently closed entries are Nook's, so undo restores those and
  // not a tab the user closes later at the same address.
  const before = new Set(recent.map((r) => r.sessionId));
  const own = findOwnEntries(closed, before, await recentlyClosedTabs());
  await saveUndo({
    kind: "close",
    windowId,
    order: tabs.flatMap((t) => (t.id === undefined ? [] : [t.id])),
    tabs: closed.map((tab, i) => ({ ...tab, sessionId: own[i] })),
  });
  return closed.length;
}

async function recentlyClosedTabs(): Promise<RecentTab[]> {
  const entries = await chrome.sessions.getRecentlyClosed({ maxResults: chrome.sessions.MAX_SESSION_RESULTS });
  return entries.flatMap((entry) =>
    entry.tab?.sessionId ? [{ sessionId: entry.tab.sessionId, url: entry.tab.url }] : [],
  );
}

/** Undoes the last grouping or close. Returns how many tabs were put back; 0 when there was nothing to undo. */
export async function undoLast(): Promise<number> {
  const record = await takeUndo();
  if (!record) return 0;
  return record.kind === "group" ? ungroup(record) : reopen(record);
}

async function ungroup({ windowId, order, tabs }: Extract<UndoRecord, { kind: "group" }>): Promise<number> {
  const open = new Set((await chrome.tabs.query({})).map((t) => t.id));
  const live = tabs.filter((id) => open.has(id));
  // One at a time, so a tab closed since doesn't stop the others.
  await Promise.all(live.map((id) => chrome.tabs.ungroup(id).catch(() => {})));
  // Left to right, so each tab's left neighbour is already back in place.
  for (const id of live) await putBack(id, windowId, order);
  return live.length;
}

/** Moves a tab back beside the tab that was on its left in `order`, in its old window. */
async function putBack(id: number, windowId: number, order: readonly number[]): Promise<void> {
  try {
    const current = (await chrome.tabs.query({ windowId })).flatMap((t) => (t.id === undefined ? [] : [t.id]));
    await chrome.tabs.move(id, { windowId, index: indexAfterLeftNeighbour(order, id, current) });
  } catch {
    // The window or the tab has closed since; leave it where it is.
  }
}

async function reopen({ windowId, order, tabs }: Extract<UndoRecord, { kind: "close" }>): Promise<number> {
  const [[active], recentTabs] = await Promise.all([
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    recentlyClosedTabs(),
  ]);
  const recent = new Set(recentTabs.map((r) => r.sessionId));
  // Groups made again during this undo, by the id the closed tabs' group had.
  const regrouped = new Map<number, number>();
  // Each reopened tab's new id, by its old one, so the next tab's left neighbour can be one of them.
  const reopenedAs = new Map<number, number>();
  for (const tab of tabs) {
    // Restoring Nook's own entry brings back the tab's history. Once other
    // closes push it past the list's 25 entries, reopening by URL is the fallback.
    const restored =
      tab.sessionId && recent.has(tab.sessionId)
        ? (await chrome.sessions.restore(tab.sessionId).catch(() => undefined))?.tab
        : undefined;
    const reopened = restored ?? (await reopenByUrl(tab.url, windowId));
    if (reopened?.id === undefined) continue;
    reopenedAs.set(tab.id, reopened.id);
    if (reopened.windowId === windowId) {
      await putBack(
        reopened.id,
        windowId,
        order.map((id) => reopenedAs.get(id) ?? id),
      );
    }
    if (tab.groupId === NO_GROUP) continue;
    // A restored tab may come back in a group the browser made again; later
    // tabs from the same old group then join that one instead of a copy.
    if (reopened.groupId !== NO_GROUP) regrouped.set(tab.groupId, reopened.groupId);
    else await regroup(reopened.id, reopened.windowId, tab, regrouped);
  }
  // Restoring focuses each tab, and maybe its window, in turn; give focus back
  // to the tab and window the user was on.
  if (active?.id !== undefined) {
    await chrome.tabs.update(active.id, { active: true }).catch(() => {});
    await chrome.windows.update(active.windowId, { focused: true }).catch(() => {});
  }
  return reopenedAs.size;
}

/**
 * Puts a reopened tab back in its old group. If the close emptied that group,
 * the browser removed it, so the first tab back makes it again with the same
 * title and colour, and the others join it.
 */
async function regroup(tabId: number, windowId: number, tab: ClosedTab, regrouped: Map<number, number>): Promise<void> {
  const groupId = regrouped.get(tab.groupId) ?? tab.groupId;
  const joined = await chrome.tabs.group({ groupId, tabIds: tabId }).catch(() => undefined);
  if (joined !== undefined || !tab.group) return;
  const created = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId } }).catch(() => {});
  if (created === undefined) return;
  regrouped.set(tab.groupId, created);
  await chrome.tabGroups.update(created, tab.group).catch(() => {});
}

/** Opens a closed tab again by its address, at the end of its old window, or of the current one if that has closed. */
async function reopenByUrl(url: string, windowId: number): Promise<chrome.tabs.Tab | undefined> {
  try {
    return await chrome.tabs.create({ url, windowId, active: false });
  } catch {
    try {
      return await chrome.tabs.create({ url, active: false });
    } catch {
      return undefined;
    }
  }
}
