// The undo record for the last tab change, and how it is put back.
//
// The record lives in chrome.storage.session: it survives a service worker
// restart, and the browser clears it when it closes. Only the last change is
// kept; an action that changes nothing leaves the previous record alone.

import type { GroupColor } from "./group-by-site";

/** The chrome.storage.session key that holds the record. */
export const UNDO_KEY = "tabs.undo";

/** A tab that Close duplicates closed. */
export interface ClosedTab {
  /** Its id while it was open, as the record's `order` lists it. */
  id: number;
  url: string;
  groupId: number;
  /** The tab's group's look, so undo can make the group again if the close emptied it. */
  group?: { title?: string; color: GroupColor };
  /** The browser's recently closed entry for this tab, when it could be found right after the close. */
  sessionId?: string;
}

/**
 * The last change, in one window. `order` is the window's tab ids, left to
 * right, just before it, so undo can put each tab back beside the same
 * neighbours even when other tabs have opened or closed since. The tabs are
 * listed left to right: for a grouping the ids of the tabs it moved, for a
 * close the tabs it closed.
 */
export type UndoRecord =
  | { kind: "group"; windowId: number; order: number[]; tabs: number[] }
  | { kind: "close"; windowId: number; order: number[]; tabs: ClosedTab[] };

export async function saveUndo(record: UndoRecord): Promise<void> {
  await chrome.storage.session.set({ [UNDO_KEY]: record });
}

/** Reads and clears the record, so one change is undone at most once. */
export async function takeUndo(): Promise<UndoRecord | undefined> {
  // Storage runs calls in the order they are made, so the read sees the record.
  const [{ [UNDO_KEY]: record }] = await Promise.all([
    chrome.storage.session.get(UNDO_KEY),
    chrome.storage.session.remove(UNDO_KEY),
  ]);
  return record as UndoRecord | undefined;
}

/** A recently closed tab as `sessions.getRecentlyClosed` lists it. */
export interface RecentTab {
  sessionId: string;
  url?: string;
}

/**
 * Finds the recently closed entries that Nook's own close created: entries
 * missing from the list taken just before the close, paired with the closed
 * tabs by URL, each used once. Matching only new entries means a tab the user
 * closes later at the same address is never mistaken for Nook's. A tab with
 * no new entry gets `undefined`, and undo reopens it by URL.
 */
export function findOwnEntries(
  closed: readonly ClosedTab[],
  before: ReadonlySet<string>,
  after: readonly RecentTab[],
): (string | undefined)[] {
  const used = new Set(before);
  return closed.map((tab) => {
    const entry = after.find((r) => r.url === tab.url && !used.has(r.sessionId));
    if (!entry) return undefined;
    used.add(entry.sessionId);
    return entry.sessionId;
  });
}

/**
 * Where to move tab `id` so it sits right after the nearest tab that was to
 * its left in `order` and is in the window now: an index into `current`, the
 * window's tab ids left to right, as chrome.tabs.move takes it (counted
 * without the tab itself, which may be in `current` or not). 0 when none of
 * the tabs to its left is there any more.
 */
export function indexAfterLeftNeighbour(order: readonly number[], id: number, current: readonly number[]): number {
  const others = current.filter((tab) => tab !== id);
  for (let i = order.indexOf(id) - 1; i >= 0; i--) {
    const index = others.indexOf(order[i] as number);
    if (index !== -1) return index + 1;
  }
  return 0;
}
