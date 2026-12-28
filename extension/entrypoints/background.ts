// Service worker: wires the right-click menus, keyboard shortcuts and
// messages (the toolbar menu's buttons among them) to the tab tools and the
// in-page script (translation and summaries), reports results on the toolbar badge, and opens and closes the
// offscreen document that hosts the model.
import { defineBackground } from "wxt/utils/define-background";

/** True only in the test builds (see wxt.config.ts). */
declare const __NOOK_TEST_BUILD__: boolean;

import { clearBadge, flashBadge, showBadge } from "../core/badge";
import type { InPageMessage, NookMessage, SummarizeTarget, TabAction, TabActionResult } from "../core/messages";
import { isTabAction } from "../core/messages";
import { closeOffscreen, ensureOffscreen } from "../core/offscreen";
import { TABS_PERMISSION } from "../core/permissions";
import type { EnsureResult, OffscreenMessage } from "../core/runtime/protocol";
import { getSettings, isExcluded } from "../core/settings";
import { openHostWith } from "../core/tasks/host";
import { closeDuplicates, groupTabs, undoLast } from "../features/tabs/actions";

const TAB_MENUS: { id: TabAction; title: string }[] = [
  { id: "group-tabs", title: "Group tabs" },
  { id: "close-duplicates", title: "Close duplicates" },
  { id: "undo", title: "Undo last change" },
];
const TRANSLATE_SELECTION = "translate-selection";
const TRANSLATE_PAGE = "translate-page";
const SUMMARIZE_SELECTION = "summarize-selection";
const SUMMARIZE_PAGE = "summarize-page";
/** The shortcut: the selection when there is one, otherwise the page. */
const SUMMARIZE = "summarize";

const showAsking = () =>
  void showBadge("…", "grouping tabs by topic…").catch((error: unknown) =>
    console.error("Nook: badge update failed", error),
  );

const RUN: Record<TabAction, (windowId: number) => Promise<Omit<TabActionResult, "action">>> = {
  "group-tabs": (windowId) => groupTabs(windowId, showAsking),
  "close-duplicates": async (windowId) => ({ count: await closeDuplicates(windowId) }),
  undo: async () => ({ count: await undoLast() }),
};

// Tab actions run one at a time, so a double press can't interleave two
// changes or save the wrong undo record. A queue in memory is enough: most
// actions take well under a second, and grouping by topic a few seconds,
// during which the model host's messages keep the worker awake.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs a tab action. Call it synchronously from the click, shortcut or
 * message handler: the tabs permission request must be its first call, with
 * nothing awaited before it, or Chrome no longer counts the user gesture.
 * Once granted, the request resolves at once without a prompt.
 */
function runTabAction(action: TabAction, windowId: number | undefined): Promise<TabActionResult> {
  const granted = chrome.permissions.request(TABS_PERMISSION);
  // runAfter handles a refusal, maybe only after an earlier action finishes;
  // mark it handled now so the worker doesn't log it as uncaught meanwhile.
  granted.catch(() => {});
  // The window is the one in front now, not when an earlier action finishes.
  const target = (async () => windowId ?? (await chrome.windows.getLastFocused()).id)();
  target.catch(() => {});
  const previous = queue;
  const result = runAfter(previous, action, target, granted);
  queue = result;
  return result;
}

async function runAfter(
  previous: Promise<unknown>,
  action: TabAction,
  windowId: Promise<number | undefined>,
  granted: Promise<boolean>,
): Promise<TabActionResult> {
  await previous;
  let result: TabActionResult;
  try {
    if (!(await granted)) {
      result = { action, count: 0, error: "no-permission" };
    } else {
      const target = await windowId;
      if (target === undefined) throw new Error("No browser window is open");
      result = { action, ...(await RUN[action](target)) };
    }
  } catch (error) {
    console.error(`Nook: ${action} failed`, error);
    result = { action, count: 0, error: error instanceof Error ? error.message : String(error) };
  }
  try {
    await report(result);
  } catch (error) {
    console.error("Nook: badge update failed", error);
  }
  return result;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function report({ action, count, error, by }: TabActionResult): Promise<void> {
  if (error === "no-permission") return flashBadge("!", "tab tools need access to your tabs", "error");
  if (error) return flashBadge("!", `that didn't work (${error})`, "error");
  if (count === 0) {
    const none = { "group-tabs": "no tabs to group", "close-duplicates": "no duplicates", undo: "nothing to undo" };
    return flashBadge("0", none[action], "info");
  }
  const done = {
    "group-tabs": `grouped ${plural(count, "tab")} by ${by ?? "site"}`,
    "close-duplicates": `closed ${plural(count, "duplicate tab")}`,
    undo: `put back ${plural(count, "tab")}`,
  };
  return flashBadge(String(count), done[action], "done");
}

/**
 * Injects the in-page script into a frame and sends it `message`. The menu
 * click or shortcut that leads here grants activeTab, which is what lets
 * Nook into the page; nothing is injected otherwise. `verb` names what
 * couldn't be done when the page can't be scripted.
 */
async function sendInPage(tab: chrome.tabs.Tab, message: InPageMessage, frameId: number, verb: string) {
  if (tab.id === undefined) return;
  try {
    const [injected] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId] },
      files: ["/in-page.js"],
    });
    // The in-page script declines a document that isn't a web page, such as an SVG file.
    if (injected?.result === false) throw new Error("Not an HTML document");
    await chrome.tabs.sendMessage(tab.id, message, { frameId });
  } catch (error) {
    // Browser pages, the web store and some frames can't be scripted.
    console.warn(`Nook: can't ${verb} in this page`, error);
    await flashBadge("!", `can't ${verb} on this page`, "error").catch(() => {});
  }
}

/**
 * Translates in a frame of `tab`, unless the page, or the frame holding the
 * selection, is on a site where translation is off, so an excluded site stays
 * off when it is embedded in another page.
 */
async function sendTranslation(
  tab: chrome.tabs.Tab | undefined,
  message: InPageMessage,
  frameId = 0,
  frameUrl?: string,
) {
  if (!tab) return;
  let excluded: string | undefined;
  try {
    const { excludedSites } = await getSettings();
    const hostnames = [tab.url, frameUrl].map((url) => (url ? URL.parse(url)?.hostname : undefined));
    excluded = hostnames.find((name) => name && isExcluded(name, excludedSites));
  } catch (error) {
    // Without the list, Nook can't tell whether translation is off here, so it doesn't translate.
    console.error("Nook: reading the excluded sites failed", error);
    await flashBadge("!", "can't translate on this page", "error").catch(() => {});
    return;
  }
  if (excluded) await flashBadge("off", `translation is off on ${excluded}`, "info");
  else await sendInPage(tab, message, frameId, "translate");
}

const translateSelection = (tab: chrome.tabs.Tab | undefined, frameId = 0, selectionText?: string, frameUrl?: string) =>
  sendTranslation(tab, { type: "translate:selection", selectionText }, frameId, frameUrl);

/** The whole page is the top frame; frames inside it are left as they are. */
const translatePage = (tab: chrome.tabs.Tab | undefined) => sendTranslation(tab, { type: "translate:page" });

/** Summaries don't follow the sites where translation is off. A page summary reads the top frame. */
async function summarize(
  tab: chrome.tabs.Tab | undefined,
  target: SummarizeTarget,
  frameId = 0,
  selectionText?: string,
) {
  if (tab) await sendInPage(tab, { type: "summarize", target, selectionText }, frameId, "summarize");
}

/** Runs `action` on the last focused window's active tab. */
async function onActiveTab(action: (tab: chrome.tabs.Tab | undefined) => Promise<void>): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await action(tab);
}

/** Nook's own full pages: the setup, and the settings, which the setup page moves on to when only part of the models is missing. */
const PAGES = ["/setup.html", "/options.html"];

/**
 * The setup tab openSetup opened last. The extension's own pages are
 * listed only once they have loaded, so a second request just after the
 * first would miss it. Kept in memory only, and used only while it loads.
 */
let setupTab: number | undefined;

/** The tab showing one of Nook's pages, the setup before the settings, or the one just opened and still loading. */
async function nookTab(): Promise<number | undefined> {
  const pages = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
  for (const path of PAGES) {
    const open = pages.find((page) => page.documentUrl?.split("#")[0] === chrome.runtime.getURL(path));
    if (open) return open.tabId;
  }
  if (setupTab === undefined) return undefined;
  const loading = await chrome.tabs.get(setupTab).catch(() => undefined);
  return loading?.status === "loading" ? setupTab : undefined;
}

/**
 * Shows the setup page: in the tab already open on one of Nook's pages, if
 * there is one, so asking again doesn't pile up tabs. An open setup page
 * loads again, and picks up where the download is. Listing the extension's
 * own pages needs no tabs permission.
 */
async function showSetup(): Promise<void> {
  const url = chrome.runtime.getURL("/setup.html");
  const tabId = await nookTab();
  if (tabId !== undefined) {
    try {
      const tab = await chrome.tabs.update(tabId, { url, active: true });
      if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      return;
    } catch {
      // The tab closed meanwhile; open another.
    }
  }
  setupTab = (await chrome.tabs.create({ url })).id;
}

/** Requests made while one is under way share it, so they open one tab between them. */
let showing: Promise<void> | undefined;
const openSetup = () => {
  showing ??= showSetup().finally(() => {
    showing = undefined;
  });
  return showing;
};

export default defineBackground({
  type: "module",
  main() {
    openHostWith(ensureOffscreen);
    clearBadge().catch((error: unknown) => console.error("Nook: badge reset failed", error));

    chrome.runtime.onInstalled.addListener(async ({ reason }) => {
      // A new user lands on the setup page once, where the download is explained and agreed to.
      // Nothing else opens a page unasked.
      if (reason === chrome.runtime.OnInstalledReason.INSTALL)
        openSetup().catch((error: unknown) => console.error("Nook: opening the setup page failed", error));
      await chrome.contextMenus.removeAll();
      // Nothing on the toolbar icon's right-click menu: a left click opens Nook's own menu with
      // every action, and the browser lists Options there itself.
      for (const { id, title } of TAB_MENUS) chrome.contextMenus.create({ id, title, contexts: ["tab"] });
      chrome.contextMenus.create({ id: TRANSLATE_SELECTION, title: "Translate selection", contexts: ["selection"] });
      // Picked again on a translated page, it shows the original.
      chrome.contextMenus.create({ id: TRANSLATE_PAGE, title: "Translate page", contexts: ["page"] });
      // With two items in one menu, the browser puts them in a submenu named Nook.
      chrome.contextMenus.create({ id: SUMMARIZE_SELECTION, title: "Summarize selection", contexts: ["selection"] });
      chrome.contextMenus.create({ id: SUMMARIZE_PAGE, title: "Summarize page", contexts: ["page"] });
    });

    chrome.contextMenus.onClicked.addListener((info, tab) => {
      if (isTabAction(info.menuItemId)) void runTabAction(info.menuItemId, tab?.windowId);
      else if (info.menuItemId === TRANSLATE_SELECTION)
        void translateSelection(tab, info.frameId, info.selectionText, info.frameUrl);
      else if (info.menuItemId === TRANSLATE_PAGE) void translatePage(tab);
      else if (info.menuItemId === SUMMARIZE_SELECTION)
        void summarize(tab, "selection", info.frameId, info.selectionText);
      else if (info.menuItemId === SUMMARIZE_PAGE) void summarize(tab, "page");
    });

    chrome.commands.onCommand.addListener((command, tab) => {
      if (isTabAction(command)) void runTabAction(command, tab?.windowId);
      else if (command === TRANSLATE_SELECTION) void translateSelection(tab);
      else if (command === TRANSLATE_PAGE) void translatePage(tab);
      else if (command === SUMMARIZE) void summarize(tab, "either");
    });

    chrome.runtime.onMessage.addListener((message: NookMessage | OffscreenMessage, sender, sendResponse) => {
      if (message?.type === "offscreen:ensure") {
        ensureOffscreen().then(
          () => sendResponse({ ok: true } satisfies EnsureResult),
          (error: unknown) => sendResponse({ ok: false, error: String(error) } satisfies EnsureResult),
        );
        return true;
      }
      if (message?.type === "offscreen:idle") {
        // A successful close ends the document, so only a failure is ever answered.
        closeOffscreen().catch((error: unknown) => {
          console.error("Nook: closing the model host failed", error);
          sendResponse({ ok: false, error: String(error) } satisfies EnsureResult);
        });
        return true;
      }
      if (message?.type === "setup:open") {
        openSetup().catch((error: unknown) => console.error("Nook: opening the setup page failed", error));
        return false;
      }
      // Only the toolbar menu sends these, so the page is the active tab of
      // the window it was opened from. The reply only says the message
      // arrived: the page shows its own progress.
      if (message?.type === "page:translate") {
        sendResponse();
        onActiveTab(translatePage).catch((error: unknown) => console.error("Nook: translating the page failed", error));
        return false;
      }
      if (message?.type === "page:summarize") {
        sendResponse();
        onActiveTab((tab) => summarize(tab, "page")).catch((error: unknown) =>
          console.error("Nook: summarizing the page failed", error),
        );
        return false;
      }
      if (message?.type !== "tabs:run" || !isTabAction(message.action)) return false;
      // runTabAction makes its permission request before this awaits anything.
      const result = runTabAction(message.action, sender.tab?.windowId);
      if (message.reply === "received") {
        sendResponse();
        return false;
      }
      void (async () => sendResponse(await result))();
      return true;
    });

    // The end-to-end tests can't click a page menu or press a browser
    // shortcut, so their builds expose the menu's action. Store builds don't.
    if (__NOOK_TEST_BUILD__) {
      Object.assign(globalThis, {
        nookTranslateSelection: translateSelection,
        nookTranslatePage: translatePage,
        nookSummarize: summarize,
      });
    }
  },
});
