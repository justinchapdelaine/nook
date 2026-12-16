// E7, Helium APIs and permissions: automatic checks of the Chromium probe
// results, run in Helium itself. Manual checks are on the page.
import { OTHER_LANGUAGES, sentence } from "../lib/fixtures";
import { KEYS } from "../lib/storage-keys";
import type { RunContext } from "./context";

async function attempt<T>(body: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await body();
  } catch (error) {
    return { error: String(error) };
  }
}

/** Resolves once the tab has finished loading; fails after `seconds`, and stops checking then. */
function loaded(tabId: number, seconds: number): Promise<void> {
  let waiting = true;
  const poll = async () => {
    while (waiting && (await chrome.tabs.get(tabId)).status !== "complete") {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  return within(seconds, "Loading the test tab", poll()).finally(() => {
    waiting = false;
  });
}

/** Fails a browser API call that never settles, so one stuck call cannot hang the run. */
function within<T>(seconds: number, what: string, call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${seconds} s`)), seconds * 1000);
  });
  return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

export async function runHeliumChecks(ctx: RunContext) {
  const result: Record<string, unknown> = {};
  result.menus = (await chrome.storage.local.get(KEYS.menus))[KEYS.menus] ?? "not registered yet";
  result.uiLanguage = chrome.i18n.getUILanguage();
  result.tabsPermission = await chrome.permissions.contains({ permissions: ["tabs"] });

  ctx.log("Detecting text language…");
  const detect: Record<string, unknown> = {};
  for (const lang of ["eng", ...OTHER_LANGUAGES] as const) {
    detect[lang] = await attempt(async () => {
      const r = await chrome.i18n.detectLanguage(sentence(2).text[lang]);
      return { reliable: r.isReliable, top: r.languages.slice(0, 2).map((l) => `${l.language} ${l.percentage}%`) };
    });
  }
  result.detectLanguage = detect;

  result.publicSuffix = await attempt(async () => {
    if (!chrome.publicSuffix) throw new Error("chrome.publicSuffix is missing");
    return Object.fromEntries(
      ["news.bbc.co.uk", "foo.github.io", "www.example.com", "localhost"].map((h) => [
        h,
        chrome.publicSuffix.getDomain(h),
      ]),
    );
  });

  ctx.log("Opening three test tabs and grouping them…");
  const url = chrome.runtime.getURL("/fixture.html");
  // Every test tab, closed at the end whatever happens, so a step that fails leaves none behind.
  // A tab that only appears after its step timed out and the run ended is closed as it appears.
  const toClose: number[] = [];
  let ended = false;
  const track = (id: number | undefined) => {
    if (id === undefined) return;
    if (ended) chrome.tabs.remove(id).catch(() => {});
    else toClose.push(id);
  };
  try {
    const open = async () => track((await chrome.tabs.create({ url, active: false })).id);
    await within(20, "Opening tabs", Promise.all([open(), open(), open()]));
    const [first, ...others] = toClose;
    if (first === undefined) throw new Error("Could not open test tabs");
    result.tabGroup = await attempt(async () => {
      const groupId = await within(20, "Grouping tabs", chrome.tabs.group({ tabIds: [first, ...others] }));
      ctx.log("Naming and colouring the group…");
      await within(20, "Naming the group", chrome.tabGroups.update(groupId, { title: "Nook test", color: "blue" }));
      ctx.log("Waiting for your answer in the “Your turn” box…");
      const visible = await ctx.askStep(
        'Look at the tab strip: is there a blue group named "Nook test" with three tabs? Press Done if yes, Skip if not.',
      );
      return { grouped: true, userSawGroup: visible };
    });
    // A step of its own, so a failure here keeps the answer above.
    ctx.log("Ungrouping…");
    result.ungroup = await attempt(async () => {
      await within(20, "Ungrouping tabs", chrome.tabs.ungroup([first, ...others]));
      return { ungrouped: true };
    });

    // Page language needs the page loaded, and a tab that never loaded may not
    // reach the recently closed list, so both steps report a load that failed.
    const tabLoaded = loaded(first, 20);
    ctx.log("Detecting the test tab's language…");
    result.pageLanguage = await attempt(async () => {
      await tabLoaded;
      return within(20, "Detecting page language", chrome.tabs.detectLanguage(first));
    });

    ctx.log("Closing a tab and restoring it…");
    result.restore = await attempt(async () => {
      await tabLoaded;
      // Find the entry by what is new in the list, as Nook's undo does: without
      // the tabs permission, Chromium 153 hides a closed tab's address and title.
      const recent = () => within(20, "Reading closed tabs", chrome.sessions.getRecentlyClosed({ maxResults: 5 }));
      const before = new Set((await recent()).map((s) => s.tab?.sessionId));
      await within(20, "Closing the tab", chrome.tabs.remove(first));
      const closed = await recent();
      // Where the address shows, it must be the test tab's, so a tab the user
      // closes meanwhile isn't taken for it.
      const entry = closed.find(
        (s) => s.tab?.sessionId && !before.has(s.tab.sessionId) && (!s.tab.url || s.tab.url === url),
      );
      if (!entry?.tab?.sessionId) return { found: false, entries: closed.length };
      const restoring = chrome.sessions.restore(entry.tab.sessionId);
      restoring.then((session) => track(session.tab?.id)).catch(() => {});
      const restored = await within(20, "Restoring the tab", restoring);
      return { found: true, restored: Boolean(restored.tab), urlVisible: Boolean(entry.tab.url) };
    });
  } finally {
    ended = true;
    // One call per tab: a tab already closed (the user's doing, or the restore step's) would fail one call for all.
    await Promise.all(toClose.map((id) => chrome.tabs.remove(id).catch(() => {})));
  }
  return result;
}
