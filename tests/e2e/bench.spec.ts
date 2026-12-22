import type { BrowserContext, Page } from "@playwright/test";
import benchModels from "../../bench/models.json" with { type: "json" };
import shared from "../../models/models.json" with { type: "json" };
import { expect, benchTest as test } from "./fixtures";

/** Every build the bench lists, and whose library it packages: Nook's own and the bench's. */
const BUILDS = [...shared.families, ...benchModels.families].flatMap((f) => f.builds).length;

async function openBench(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/bench.html`);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
}

/** E7's test tabs that are open. */
const fixtureTabs = (context: BrowserContext) => context.pages().filter((p) => p.url().endsWith("/fixture.html"));

async function results(page: Page) {
  return JSON.parse(await page.locator("#results").inputValue());
}

test("the page loads without touching the network for models", async ({ context, page, extensionId }) => {
  const remote: string[] = [];
  context.on("request", (request) => {
    if (!request.url().startsWith("chrome-extension://")) remote.push(request.url());
  });
  await openBench(page, extensionId);
  await expect(page.locator("#models tr")).toHaveCount(BUILDS);
  await expect(page.locator("#models button", { hasText: "Download" }).first()).toBeVisible();
  const block = await results(page);
  expect(block.schema).toBe("nook-bench/1");
  expect(block.env.gpu, JSON.stringify(block.env.gpu)).toMatchObject({ available: true });
  expect(remote).toEqual([]);
});

test("E0: both hosts see WebGPU and compile every packaged model library", async ({ page, extensionId }) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e0"]');
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished|error/, { timeout: 90_000 });
  const { e0 } = await results(page);
  expect(e0.error).toBeUndefined();
  for (const host of ["offscreen", "sw"]) {
    expect(e0.hosts[host].gpu.available).toBe(true);
    expect(e0.hosts[host].libs).toHaveLength(BUILDS);
    for (const lib of e0.hosts[host].libs) {
      expect(lib.error).toBeUndefined();
      expect(lib.sha256Ok).toBe(true);
    }
  }
});

test("E7: menus register and the automatic tab checks pass", async ({ context, page, extensionId }) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e7"]');
  await card.getByRole("button", { name: "Run automatic checks" }).click();
  // The run asks whether the tab group is visible; answer Done.
  await page.locator("#step-dialog").getByRole("button", { name: "Done" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished|error/, { timeout: 60_000 });
  const { e7 } = await results(page);
  expect(e7.error).toBeUndefined();
  expect(e7.menus).toEqual({ "tab-a": "ok", "tab-b": "ok", "request-tabs": "ok", probe: "ok" });
  expect(e7.tabGroup).toEqual({ grouped: true, userSawGroup: true });
  expect(e7.ungroup).toEqual({ ungrouped: true });
  expect(e7.publicSuffix["news.bbc.co.uk"]).toBe("bbc.co.uk");
  expect(e7.detectLanguage.fra.top[0]).toMatch(/^fr /);
  expect(e7.restore, JSON.stringify(e7.restore)).toMatchObject({ found: true, restored: true });
  // Every test tab is closed again, the restored one included.
  await expect.poll(() => fixtureTabs(context).length).toBe(0);
});

test("E7: a step that fails still closes the test tabs", async ({ context, page, extensionId }) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e7"]');
  await card.getByRole("button", { name: "Run automatic checks" }).click();
  // Close a test tab while the run waits for an answer, so the later steps on it fail.
  const dialog = page.locator("#step-dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => fixtureTabs(context).length).toBe(3);
  await fixtureTabs(context)[0]?.close();
  await expect.poll(() => fixtureTabs(context).length).toBe(2);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished|error/, { timeout: 60_000 });
  await expect.poll(() => fixtureTabs(context).length).toBe(0);
});

test("Enter in the GPU memory dialog records the reading", async ({ page, extensionId }) => {
  await openBench(page, extensionId);
  const dialog = page.locator("#vram-dialog");
  // The page opens it only after a model loads, which needs a GPU; open it as askVram does.
  await page.evaluate(() => {
    const element = document.querySelector<HTMLDialogElement>("#vram-dialog");
    if (element) element.returnValue = "";
    element?.showModal();
  });
  await dialog.locator("input[name=gb]").fill("3.4");
  await page.keyboard.press("Enter");
  await expect(dialog).not.toBeVisible();
  expect(await dialog.evaluate((element: HTMLDialogElement) => element.returnValue)).toBe("ok");
  // Skip works even when the field holds a value its checks would refuse.
  await page.evaluate(() => document.querySelector<HTMLDialogElement>("#vram-dialog")?.showModal());
  await dialog.locator("input[name=gb]").fill("3.456");
  await dialog.getByRole("button", { name: "Skip" }).click();
  await expect(dialog).not.toBeVisible();
});

test("Clear results also clears the E7 answers on the page", async ({ page, extensionId }) => {
  await openBench(page, extensionId);
  await page.getByRole("radio", { name: "No" }).check();
  const notes = page.getByRole("textbox", { name: "Notes" });
  await expect.poll(async () => (await results(page)).e7Manual).toEqual({ tabMenuVisible: "no" });
  // Clear straight after typing: the click saves the field first, and Clear must still win.
  await notes.fill("Menus took a while");
  await page.getByRole("button", { name: "Clear results" }).click();
  await expect.poll(async () => (await results(page)).e7Manual).toBeUndefined();
  await expect(page.getByRole("radio", { name: "No" })).not.toBeChecked();
  await expect(notes).toHaveValue("");
});

test("model experiments skip models that are not downloaded, and results survive a reload", async ({
  page,
  extensionId,
}) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e2"]');
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished/, { timeout: 30_000 });
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 2B");
  // The results box refreshes just after the status line, so wait for it.
  await expect.poll(async () => (await results(page)).e2?.models).toEqual({});
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  expect((await results(page)).e2.models).toEqual({});
});

test("E8: the grouping run skips models that are not downloaded and lists its windows", async ({
  page,
  extensionId,
}) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e8"]');
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished/, { timeout: 30_000 });
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 2B");
  await expect.poll(async () => (await results(page)).e8?.models).toEqual({});
  expect((await results(page)).e8.windows).toEqual({ trip: 18, work: 20, shopping: 22, streaming: 18, mixed: 25 });
});

test("E9: the formatting run collects its sentences with Nook's own code and skips models not downloaded", async ({
  page,
  extensionId,
}) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e9"]');
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished/, { timeout: 30_000 });
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 2B");
  await expect.poll(async () => (await results(page)).e9?.models).toEqual({});
  const { sentences, example } = (await results(page)).e9;
  expect(sentences).toBe(24);
  expect(example).toMatch(/<b1>.*<a2>.*<\/a2>.*<\/b1>/);
});

test("E10: the load freeze run skips models not downloaded", async ({ page, extensionId }) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e10"]');
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished/, { timeout: 30_000 });
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 2B");
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 0.8B");
  await expect.poll(async () => (await results(page)).e10?.models).toEqual({});
  expect((await results(page)).e10.modes.stock).toBe("all at once");
});

test("E11: the summary run also tries the candidate models, skipping those not downloaded", async ({
  page,
  extensionId,
}) => {
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e11"]');
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished/, { timeout: 30_000 });
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 2B");
  await expect(card.locator(".log")).toContainText("Skipping Gemma 4 E2B");
  await expect(card.locator(".log")).toContainText("Skipping LFM3 1.7B");
  await expect.poll(async () => (await results(page)).e11?.models).toEqual({});
  expect((await results(page)).e11.jobs).toHaveLength(6);
});

test("E12: the similarity run skips Harrier and the chat models when they can't run, and lists its windows", async ({
  page,
  extensionId,
}) => {
  // Harrier is packed only on a machine that has converted it, and its q4f16 build needs a GPU
  // feature the test browser lacks, so it is skipped either way.
  await openBench(page, extensionId);
  const card = page.locator('[data-exp="e12"]');
  await card.getByRole("checkbox", { name: "Also run Nook's own prompt" }).check();
  await card.getByRole("button", { name: "Run" }).click();
  await expect(card.locator(".status")).toHaveText(/Finished/, { timeout: 30_000 });
  await expect(card.locator(".log")).toContainText("Skipping Harrier");
  await expect(card.locator(".log")).toContainText("Skipping Qwen3.5 2B");
  await expect.poll(async () => (await results(page)).e12?.models).toEqual({});
  const { harrier, windows } = (await results(page)).e12;
  expect(harrier).toEqual({});
  expect(Object.keys(windows)).toHaveLength(11);
});
