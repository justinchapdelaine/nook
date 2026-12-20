// Typed message contracts between Nook's contexts. Each request names its
// reply type here, so sender and receiver can't drift apart.

/** The tab tools, as menus, shortcuts and messages name them. */
export const TAB_ACTIONS = ["group-tabs", "close-duplicates", "undo"] as const;
export type TabAction = (typeof TAB_ACTIONS)[number];

export function isTabAction(value: unknown): value is TabAction {
  return (TAB_ACTIONS as readonly unknown[]).includes(value);
}

/** How Group tabs decided: by topic with the model, or by site alone (no model downloaded, or its answer didn't work). */
export type GroupedBy = "topic" | "site";

/**
 * What a tab action did. `count` is the number of tabs grouped, closed or
 * restored; 0 means there was nothing to do. `error` is set when the action
 * could not run: "no-permission" when the user declined tab access.
 */
export interface TabActionResult {
  action: TabAction;
  count: number;
  /** For group-tabs: whether the model grouped by topic, or the rules by site. */
  by?: GroupedBy;
  error?: "no-permission" | (string & {});
}

/**
 * Asks the service worker to run a tab action in the sender's window, or the
 * last focused one. Send it straight from a click handler: the service worker
 * asks for tab access first, and needs the click to still count as a user
 * gesture. Reply: TabActionResult, or nothing as soon as the action is
 * queued when `reply` is "received" (for the toolbar menu, which closes then).
 */
export interface RunTabActionMessage {
  type: "tabs:run";
  action: TabAction;
  reply?: "received";
}

/**
 * From the service worker to the translator it just injected into a frame:
 * translate the frame's selected text. `selectionText` is the browser's copy
 * of it, from a context menu click, used when the frame's own selection is
 * gone. No reply.
 */
export interface TranslateSelectionMessage {
  type: "translate:selection";
  selectionText?: string;
}

/**
 * From the service worker to the translator it just injected into the top
 * frame: translate the page, or, when it is translated or being translated,
 * put the original back. No reply.
 */
export interface TranslatePageMessage {
  type: "translate:page";
}

/**
 * From the service worker to the in-page script it just injected into a
 * frame: summarize the target. `selectionText` is as in
 * TranslateSelectionMessage. No reply.
 */
export interface SummarizeMessage {
  type: "summarize";
  target: SummarizeTarget;
  selectionText?: string;
}

/** What Summarize reads: the selection, the page, or ("either") the selection when there is one and otherwise the page. */
export type SummarizeTarget = "selection" | "page" | "either";

/** What the service worker sends the in-page script. */
export type InPageMessage = TranslateSelectionMessage | TranslatePageMessage | SummarizeMessage;

/** From the in-page script: no model is downloaded, so open the settings page at the download step. No reply. */
export interface OpenSetupMessage {
  type: "setup:open";
}

/**
 * From the toolbar menu: translate the page in the last focused window's
 * active tab, or show its original. Opening the menu grants activeTab for
 * that tab, which is what lets Nook into the page. No reply.
 */
export interface TranslateActivePageMessage {
  type: "page:translate";
}

/** From the toolbar menu: summarize the page in the last focused window's active tab, as for TranslateActivePageMessage. No reply. */
export interface SummarizeActivePageMessage {
  type: "page:summarize";
}

export type NookMessage =
  | RunTabActionMessage
  | OpenSetupMessage
  | TranslateActivePageMessage
  | SummarizeActivePageMessage;
