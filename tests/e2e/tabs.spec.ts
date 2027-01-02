import type { Page } from "@playwright/test";
import { UNDO_KEY } from "../../extension/features/tabs/undo";
import { expect, nookTest as test } from "./fixtures";
import { badge, closeLastTab, closeTab, openTabs, run, windowTabs } from "./tab-helpers";
import { openSettings } from "./translate-helpers";

test.beforeEach(async ({ context, extensionId }) => {
  // Use the first tab for the settings page, so the window holds only it and the tabs a test opens.
  const page = context.pages()[0] ?? (await context.newPage());
  await openSettings(page, extensionId);
});

test("the settings page lists the shortcuts and shows tab access", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await expect(page.locator("#access")).toContainText("can see the titles and addresses of your tabs");
  await expect(page.locator("#shortcuts dd")).toHaveText([
    "Translate the selected text",
    "Translate the page, or show the original",
    "Summarize the selected text, or the page",
    "Group tabs by topic or site",
    "Close duplicate tabs",
    "Undo the last tab change",
  ]);
  // Every suggested key was accepted; the browser leaves a key it refuses unset. Translate page and Summarize have none to suggest.
  await expect(page.locator("#shortcuts dt")).toHaveText([
    "Alt+Shift+L",
    "Not set",
    "Not set",
    "Alt+Shift+G",
    "Alt+Shift+D",
    "Alt+Shift+U",
  ]);
  // Back from changing a shortcut on the browser's page, the list shows the new keys. That page can't be
  // driven here, so the browser's answer is changed in the page instead.
  await page.evaluate(() => {
    const getAll = chrome.commands.getAll;
    chrome.commands.getAll = async () =>
      (await getAll()).map((c) => (c.name === "translate-page" ? { ...c, shortcut: "Alt+Shift+P" } : c));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#shortcuts dt").nth(1)).toHaveText("Alt+Shift+P");
});

test("close duplicates keeps one tab per page, and undo brings the others back", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, [
    "http://a.example.com/x",
    "http://b.example.com/",
    "http://a.example.com/x#part",
    "http://a.example.com/x?utm_source=feed",
    "http://a.example.com/x/",
  ]);
  const before = await windowTabs(page);

  expect(await run(page, "close-duplicates")).toEqual({ action: "close-duplicates", count: 2 });
  expect((await windowTabs(page)).map((t) => t.url)).toEqual([
    page.url(),
    "http://a.example.com/x",
    "http://b.example.com/",
    "http://a.example.com/x/",
  ]);
  expect(await badge(page)).toBe("2");

  expect(await run(page, "close-duplicates")).toEqual({ action: "close-duplicates", count: 0 });

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 2 });
  expect(await windowTabs(page)).toEqual(before);
  await expect(page).toHaveURL(/options\.html$/);
  expect(await page.evaluate(async () => (await chrome.tabs.getCurrent())?.active)).toBe(true);

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 0 });
});

test("undo restores the tabs Nook closed, not a later tab the user closed at the same address", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, ["http://a.example.com/x", "http://a.example.com/x#part"]);
  const before = await windowTabs(page);
  expect(await run(page, "close-duplicates")).toEqual({ action: "close-duplicates", count: 1 });
  // Nook found its own recently closed entry, so undo can restore the tab with its history.
  const sessionId = await page.evaluate(async (key) => {
    const { [key]: record } = await chrome.storage.session.get(key);
    return (record as { tabs: { sessionId?: string }[] }).tabs[0]?.sessionId;
  }, UNDO_KEY);
  expect(sessionId).toEqual(expect.any(String));

  // The user opens the same address again and closes it themselves.
  await openTabs(page, ["http://a.example.com/x#part"]);
  await closeLastTab(page);
  const userEntry = await page.evaluate(async () => (await chrome.sessions.getRecentlyClosed())[0]?.tab?.sessionId);

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 1 });
  expect(await windowTabs(page)).toEqual(before);
  // The user's own closed tab is still waiting in the recently closed list.
  expect(await page.evaluate(async () => (await chrome.sessions.getRecentlyClosed())[0]?.tab?.sessionId)).toBe(
    userEntry,
  );
});

test("undo brings back a group that closing its duplicate tabs emptied", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, ["http://a.example.com/x", "http://a.example.com/x#one", "http://a.example.com/x#two"]);
  await page.evaluate(async () => {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const ids = tabs.slice(-2).map((t) => t.id) as [number, number];
    const groupId = await chrome.tabs.group({ tabIds: ids });
    await chrome.tabGroups.update(groupId, { title: "Mine", color: "red" });
  });
  const before = await windowTabs(page);

  expect(await run(page, "close-duplicates")).toEqual({ action: "close-duplicates", count: 2 });
  expect((await windowTabs(page)).some((t) => t.group === "Mine")).toBe(false);

  // Push Nook's entries off the browser's recently closed list, so undo has to
  // reopen by URL and make the group itself.
  for (let i = 0; i < 25; i++) {
    await openTabs(page, [`http://filler.test/${i}`]);
    await closeLastTab(page);
  }

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 2 });
  // A tab reopened by URL reports an empty URL until its navigation commits.
  await expect.poll(() => windowTabs(page)).toEqual(before);
});

test("group by site groups by registrable domain, and undo puts every tab back", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, [
    "http://news.example.co.uk/a",
    "http://docs.example.com/",
    "http://other.test/",
    "http://www.example.co.uk/b",
    "http://www.example.com/c",
  ]);

  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 4, by: "site" });
  const grouped = await windowTabs(page);
  expect(grouped.filter((t) => t.group === "example.co.uk").map((t) => t.url)).toEqual([
    "http://news.example.co.uk/a",
    "http://www.example.co.uk/b",
  ]);
  expect(grouped.filter((t) => t.group === "example.com").map((t) => t.url)).toEqual([
    "http://docs.example.com/",
    "http://www.example.com/c",
  ]);
  expect(grouped.find((t) => t.url === "http://other.test/")?.group).toBeUndefined();

  // A tab opened later joins its site's existing group on the next run.
  await openTabs(page, ["http://shop.example.com/"]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 1, by: "site" });
  expect((await windowTabs(page)).find((t) => t.url === "http://shop.example.com/")?.group).toBe("example.com");

  // Undo reverses the last run only.
  expect(await run(page, "undo")).toEqual({ action: "undo", count: 1 });
  expect((await windowTabs(page)).filter((t) => t.group === "example.com")).toHaveLength(2);
});

test("a group that can't be made doesn't stop the others", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, [
    "http://a.example.com/",
    "http://b.example.org/",
    "http://c.example.com/",
    "http://d.example.org/",
  ]);
  // Make grouping the example.org tabs fail, as it does when one closes at that moment.
  const [worker] = context.serviceWorkers();
  await worker?.evaluate(() => {
    const group = chrome.tabs.group.bind(chrome.tabs);
    chrome.tabs.group = (async (options: chrome.tabs.GroupOptions) => {
      const ids = [options.tabIds].flat();
      const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      if (tabs.some((tab) => tab.url && new URL(tab.url).hostname.endsWith(".example.org")))
        throw new Error("No tab with id");
      return group(options);
    }) as typeof chrome.tabs.group;
  });

  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });
  const tabs = await windowTabs(page);
  expect(tabs.filter((t) => t.group === "example.com").map((t) => t.url)).toEqual([
    "http://a.example.com/",
    "http://c.example.com/",
  ]);
  expect(tabs.filter((t) => t.group === undefined).map((t) => t.url)).toEqual([
    page.url(),
    "http://b.example.org/",
    "http://d.example.org/",
  ]);
});

test("a grouping where no group can be made reports the failure", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, ["http://a.example.com/", "http://c.example.com/"]);
  const [worker] = context.serviceWorkers();
  await worker?.evaluate(() => {
    chrome.tabs.group = (async () => {
      throw new Error("Grouping is off");
    }) as typeof chrome.tabs.group;
  });

  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 0, error: "Grouping is off" });
  expect(await badge(page)).toBe("!");
});

test("undo puts grouped tabs back beside the same tabs, after a tab to their left closed", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, ["http://gone.test/", "http://b.example.com/", "http://c.test/", "http://d.example.com/"]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });
  await closeTab(page, "http://gone.test/");

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 2 });
  expect((await windowTabs(page)).map((t) => t.url)).toEqual([
    page.url(),
    "http://b.example.com/",
    "http://c.test/",
    "http://d.example.com/",
  ]);
});

for (const from of ["the recently closed list", "their addresses"]) {
  test(`undo reopens closed duplicates beside the same tabs, after a tab to their left closed (from ${from})`, async ({
    context,
  }) => {
    const page = context.pages()[0] as Page;
    await openTabs(page, [
      "http://gone.test/",
      "http://a.test/",
      "http://g1.test/",
      "http://a.test/#2",
      "http://g2.test/",
      "http://a.test/#3",
    ]);
    // The last four in a group, so the reopened tabs must land inside it.
    await page.evaluate(async () => {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const groupId = await chrome.tabs.group({ tabIds: tabs.slice(-4).map((t) => t.id) as [number, ...number[]] });
      await chrome.tabGroups.update(groupId, { title: "Mine" });
    });
    expect(await run(page, "close-duplicates")).toEqual({ action: "close-duplicates", count: 2 });
    await closeTab(page, "http://gone.test/");
    if (from === "their addresses") {
      for (let i = 0; i < 25; i++) {
        await openTabs(page, [`http://filler.test/${i}`]);
        await closeLastTab(page);
      }
    }

    // The user is on a tab in a group of its own, which a tab opened beside it would join.
    await page.evaluate(async () => {
      const tab = await chrome.tabs.getCurrent();
      const groupId = await chrome.tabs.group({ tabIds: tab?.id as number });
      await chrome.tabGroups.update(groupId, { title: "Here" });
    });

    expect(await run(page, "undo")).toEqual({ action: "undo", count: 2 });
    // A tab reopened by URL reports an empty URL until its navigation commits.
    await expect
      .poll(() => windowTabs(page))
      .toEqual([
        { url: page.url(), group: "Here" },
        { url: "http://a.test/" },
        { url: "http://g1.test/", group: "Mine" },
        { url: "http://a.test/#2", group: "Mine" },
        { url: "http://g2.test/", group: "Mine" },
        { url: "http://a.test/#3", group: "Mine" },
      ]);
  });
}

test("undo still works after the service worker restarts", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, ["http://a.example.com/", "http://b.example.org/", "http://c.example.com/"]);
  const before = await windowTabs(page);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });

  // Stop the service worker, as the browser does when it is idle, and wait until it has stopped.
  const cdp = await context.newCDPSession(page);
  const stopped = new Promise<void>((resolve) =>
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
      if (versions.some((v) => v.runningStatus === "stopped")) resolve();
    }),
  );
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await stopped;
  await cdp.detach();

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 2 });
  expect(await windowTabs(page)).toEqual(before);
});

test("the toolbar menu runs a tab action and shows each action's shortcut", async ({ context, extensionId }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, ["http://a.example.com/x", "http://a.example.com/x#part"]);
  // The menu opens as a popup on a real click; here it is opened as a page in the same window.
  const menu = await context.newPage();
  await menu.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(menu.locator("button kbd")).toHaveText(["", "", "Alt+Shift+G", "Alt+Shift+D", "Alt+Shift+U"]);

  // A menu to screen readers, which arrow keys move through, skipping the rules between groups.
  const cdp = await context.newCDPSession(menu);
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: { role?: { value: string } }[] };
  const roles = nodes.map((node) => node.role?.value);
  expect(roles.filter((role) => role === "menu")).toHaveLength(1);
  expect(roles.filter((role) => role === "menuitem")).toHaveLength(6);
  await menu.keyboard.press("Tab");
  await expect(menu.getByRole("button", { name: /Translate page/ })).toBeFocused();
  await menu.keyboard.press("ArrowDown");
  await expect(menu.getByRole("button", { name: /Summarize page/ })).toBeFocused();
  await menu.keyboard.press("ArrowDown");
  await expect(menu.getByRole("button", { name: /Group tabs/ })).toBeFocused();
  await menu.keyboard.press("End");
  await expect(menu.getByRole("button", { name: "Settings" })).toBeFocused();
  await menu.keyboard.press("ArrowUp");
  await expect(menu.getByRole("button", { name: /Undo last change/ })).toBeFocused();

  await menu.getByRole("button", { name: /Close duplicates/ }).click();
  await expect.poll(() => badge(page)).toBe("1");
  expect((await windowTabs(page)).map((t) => t.url)).not.toContain("http://a.example.com/x#part");
});
