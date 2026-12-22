// Group tabs by topic, against the scripted fake engine (tests/e2e/fake-engine.ts),
// which finds tabs alike when their titles start with the same word, and names
// a group after that word.
import type { Page } from "@playwright/test";
import { CACHE } from "./fake-engine-keys";
import { expect, nookTest as test } from "./fixtures";
import { badge, closeLastTab, openSettings, openTabs, run, windowTabs } from "./tab-helpers";
import { downloadModel } from "./translate-helpers";

/** The window's groups, by title, each with its tabs' URLs. */
async function groupsOf(page: Page) {
  const groups: Record<string, string[]> = {};
  for (const tab of await windowTabs(page)) {
    if (tab.group !== undefined) groups[tab.group] = [...(groups[tab.group] ?? []), tab.url ?? ""];
  }
  return groups;
}

const tooltip = (page: Page) => page.evaluate(() => chrome.action.getTitle({}));

test.beforeEach(async ({ context, extensionId }) => {
  const page = context.pages()[0] ?? (await context.newPage());
  await openSettings(page, extensionId);
});

test("with the model, tabs are grouped by topic, and undo puts them back", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  await openTabs(page, [
    ["http://food.test/soup", "Recipe: lentil soup"],
    ["http://code.test/pr", "Code review"],
    ["http://bake.test/bread", "Recipe for bread"],
    ["http://code.test/issue", "Code issue 42"],
    ["http://news.test/", "Weather today"],
  ]);
  const before = await windowTabs(page);

  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 4, by: "topic" });
  expect(await groupsOf(page)).toEqual({
    Recipe: ["http://food.test/soup", "http://bake.test/bread"],
    Code: ["http://code.test/pr", "http://code.test/issue"],
  });
  expect(await badge(page)).toBe("4");
  expect(await tooltip(page)).toBe("Nook: grouped 4 tabs by topic");

  expect(await run(page, "undo")).toEqual({ action: "undo", count: 4 });
  expect(await windowTabs(page)).toEqual(before);
});

test("a new tab joins the existing group whose tabs are like it, whatever the group's name", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  await openTabs(page, [
    ["http://a.test/", "Trip to Lisbon"],
    ["http://b.test/", "Trip hotels"],
  ]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "topic" });

  await page.evaluate(async () => {
    const [group] = await chrome.tabGroups.query({ title: "Trip" });
    if (group) await chrome.tabGroups.update(group.id, { title: "Holiday" });
  });

  await openTabs(page, [["http://c.test/", "Trip museums"]]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 1, by: "topic" });
  expect(await groupsOf(page)).toEqual({ Holiday: ["http://a.test/", "http://b.test/", "http://c.test/"] });
});

test("tabs closed while the model answers are left out, and the badge shows the wait", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  await openTabs(page, [
    ["http://a.test/", "Slow one"],
    ["http://b.test/", "Slow two"],
    ["http://c.test/", "Slow three"],
  ]);
  const result = run(page, "group-tabs");
  await expect.poll(() => badge(page)).toBe("…");
  await closeLastTab(page);
  expect(await result).toEqual({ action: "group-tabs", count: 2, by: "topic" });
  expect(await groupsOf(page)).toEqual({ Slow: ["http://a.test/", "http://b.test/"] });
});

test("a name that doesn't check out is asked for again", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  await openTabs(page, [
    ["http://a.test/", "Garden flaky tomatoes"],
    ["http://b.test/", "Garden tools"],
  ]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "topic" });
  expect(await groupsOf(page)).toEqual({ Garden: ["http://a.test/", "http://b.test/"] });
});

test("when no group gets a name in two tries, tabs are grouped by site", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  await openTabs(page, [
    ["http://a.example.com/", "Badjson one"],
    ["http://b.example.com/", "Badjson two"],
    ["http://other.test/", "Three"],
  ]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });
  expect(await groupsOf(page)).toEqual({ "example.com": ["http://a.example.com/", "http://b.example.com/"] });
  expect(await tooltip(page)).toBe("Nook: grouped 2 tabs by site");
});

test("without a downloaded model, tabs are grouped by site", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await openTabs(page, [
    ["http://a.example.com/", "Recipe one"],
    ["http://b.example.com/", "Code two"],
    ["http://food.test/", "Recipe three"],
  ]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });
  expect(await groupsOf(page)).toEqual({ "example.com": ["http://a.example.com/", "http://b.example.com/"] });
});

test("when no tab is like another, tabs are grouped by site", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  await openTabs(page, [
    ["http://a.example.com/", "Alpha"],
    ["http://b.example.com/", "Beta"],
  ]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });
  expect(await groupsOf(page)).toEqual({ "example.com": ["http://a.example.com/", "http://b.example.com/"] });
});

test("a big window with long titles is grouped in one press", async ({ context }) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  const long = "東".repeat(200);
  const urls = Array.from({ length: 40 }, (_, i) => `http://t${i}.test/${long}`);
  await openTabs(
    page,
    urls.map((url) => [url, `Trip ${long}`]),
  );
  const before = await windowTabs(page);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 40, by: "topic" });
  expect((await groupsOf(page)).Trip).toHaveLength(40);
  expect(await run(page, "undo")).toEqual({ action: "undo", count: 40 });
  expect(await windowTabs(page)).toEqual(before);
});

test("with only the language model downloaded, tabs are grouped by site and the settings offer the small model", async ({
  context,
}) => {
  const page = context.pages()[0] as Page;
  await downloadModel(page);
  // As left by a version of Nook that had no embedding model.
  await page.evaluate(async (name) => {
    const cache = await caches.open(name);
    for (const key of await cache.keys()) if (key.url.includes("harrier")) await cache.delete(key);
  }, CACHE);
  await openTabs(page, [
    ["http://a.example.com/", "Trip one"],
    ["http://b.test/", "Trip two"],
    ["http://c.example.com/", "Three"],
  ]);
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "site" });
  expect(await run(page, "undo")).toEqual({ action: "undo", count: 2 });

  await page.reload();
  await expect(page.locator("#model-status")).toHaveText(
    "Qwen3.5 2B is downloaded and ready. Grouping tabs by topic also needs Harrier 270M, a small model that finds the tabs that go together.",
  );
  await page.getByRole("button", { name: "Download Harrier 270M (0.2 GB)" }).click();
  await expect(page.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
  expect(await run(page, "group-tabs")).toEqual({ action: "group-tabs", count: 2, by: "topic" });
});
