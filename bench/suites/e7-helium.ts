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

/** Resolves once the tab has finished loading. */
async function loaded(tabId: number): Promise<void> {
  while ((await chrome.tabs.get(tabId)).status !== "complete") {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Fails a browser API call that never settles, so one stuck call cannot hang the run. */
function within<T>(seconds: number, what: string, call: Promise<T>): Promise<T> {
  return Promise.race([
    call,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${what} did not finish within ${seconds} s`)), seconds * 1000),
    ),
  ]);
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
  const tabs = await within(
    20,
    "Opening tabs",
    Promise.all([1, 2, 3].map(() => chrome.tabs.create({ url, active: false }))),
  );
  const ids = tabs.flatMap((t) => (t.id === undefined ? [] : [t.id]));
  const [first, ...others] = ids;
  if (first === undefined) throw new Error("Could not open test tabs");
  result.tabGroup = await attempt(async () => {
    const groupId = await within(20, "Grouping tabs", chrome.tabs.group({ tabIds: [first, ...others] }));
    ctx.log("Naming and colouring the group…");
    await within(20, "Naming the group", chrome.tabGroups.update(groupId, { title: "Nook test", color: "blue" }));
    ctx.log("Waiting for your answer in the “Your turn” box…");
    const visible = await ctx.askStep(
      'Look at the tab strip: is there a blue group named "Nook test" with three tabs? Press Done if yes, Skip if not.',
    );
    ctx.log("Ungrouping…");
    await within(20, "Ungrouping tabs", chrome.tabs.ungroup([first, ...others]));
    return { grouped: true, userSawGroup: visible };
  });

  // Page language needs the page loaded, and the browser keeps a closed tab
  // in its recently closed list only once its page has loaded. A fixed wait
  // wasn't always enough on a slow machine.
  await within(20, "Loading the test tab", loaded(first));
  ctx.log("Detecting the test tab's language…");
  result.pageLanguage = await attempt(() => within(20, "Detecting page language", chrome.tabs.detectLanguage(first)));

  ctx.log("Closing a tab and restoring it…");
  result.restore = await attempt(async () => {
    await within(20, "Closing the tab", chrome.tabs.remove(first));
    // The browser may add the tab to its recently closed list a moment after
    // the close resolves, so look a few times.
    let closed: chrome.sessions.Session[] = [];
    let entry: chrome.sessions.Session | undefined;
    for (let tries = 0; tries < 20 && !entry; tries++) {
      if (tries > 0) await new Promise((resolve) => setTimeout(resolve, 100));
      closed = await within(20, "Reading closed tabs", chrome.sessions.getRecentlyClosed({ maxResults: 5 }));
      entry = closed.find((s) => s.tab && (s.tab.url === url || s.tab.title === "Nook Bench test tab"));
    }
    if (!entry?.tab?.sessionId) {
      // What the list held instead, to see why the tab wasn't found.
      const entries = closed.map((s) =>
        s.window ? "a window" : (s.tab?.url ?? s.tab?.title ?? "a tab with no address"),
      );
      return { found: false, entries };
    }
    const restored = await within(20, "Restoring the tab", chrome.sessions.restore(entry.tab.sessionId));
    if (restored.tab?.id !== undefined) others.push(restored.tab.id);
    return { found: true, restored: Boolean(restored.tab), urlVisible: Boolean(entry.tab.url) };
  });
  await chrome.tabs.remove(others).catch(() => {});
  return result;
}
