// The setup page a new user sees: choosing a model, its download in the
// background, and the steps that show how to use Nook.

import type { Page } from "@playwright/test";
import { expect, nookTest as test } from "./fixtures";
import {
  bubble,
  download,
  failNextLoad,
  noWebGPU,
  READY,
  settings,
  slowNextCheck,
  storedSettings,
  translateOn,
} from "./translate-helpers";

const open = (page: Page, extensionId: string, hash = "") =>
  page.goto(`chrome-extension://${extensionId}/setup.html${hash}`);
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.locator("#status");

/** Presses Done, and waits for the page to close. It can close before the click reports back, which isn't a failure. */
async function pressDone(page: Page) {
  const closed = page.waitForEvent("close");
  await button(page, "Done")
    .click()
    .catch(() => {});
  await closed;
}

test("the setup downloads the chosen model while it shows how to use Nook, then closes", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  // The 0.8B model takes a few seconds to "download", long enough to go through the steps.
  await open(page, extensionId);
  await expect(heading(page)).toHaveText("Choose an AI model");
  await expect(page.locator("#models label")).toContainText(["0.4 GB download", "1.1 GB download", "2.4 GB download"]);
  await expect(page.getByRole("radio", { name: /Recommended/ })).toBeChecked();
  await expect(status(page)).toHaveText(
    "The download starts when you click Next. It also includes 1.2 GB for translation and tab groups.",
  );
  await expect(button(page, "Back")).toBeHidden();
  await page.getByRole("radio", { name: /Basic/ }).check();
  await button(page, "Next").click();

  // The heading takes the focus, so a screen reader reads the new step.
  await expect(heading(page)).toHaveText("Translate selected text");
  await expect(heading(page)).toBeFocused();
  await expect(status(page)).toHaveText("Downloading…");
  await expect(page.getByRole("progressbar")).toBeVisible();
  // The model can't change once its download runs.
  await expect(button(page, "Back")).toBeHidden();
  expect((await storedSettings(serviceWorker)).model).toBe("Qwen3.5-0.8B");

  await button(page, "Next").click();
  await expect(heading(page)).toHaveText("Summarize or translate a page");
  await button(page, "Back").click();
  await expect(heading(page)).toHaveText("Translate selected text");
  await button(page, "Next").click();
  await button(page, "Next").click();
  await expect(heading(page)).toHaveText("Group your tabs");
  await expect(status(page)).toHaveText("Still downloading. This will continue if you close the page.");
  await expect(status(page)).toHaveText("Nook is ready to use", { timeout: 10_000 });
  await expect(page.getByRole("progressbar")).toBeHidden();

  await context.newPage();
  await pressDone(page);
});

test("closing the setup keeps the download going, and opening it again follows it", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  await open(page, extensionId);
  await page.getByRole("radio", { name: /Basic/ }).check();
  await button(page, "Next").click();
  await expect(status(page)).toHaveText("Downloading…");
  // A feature tried meanwhile says what it waits for, then carries on.
  const article = await context.newPage();
  await translateOn(article, serviceWorker, "/french");
  await expect.poll(async () => (await bubble(article))?.status).toContain("Waiting for Nook's AI model");
  await page.close();
  const reopened = await context.newPage();
  await open(reopened, extensionId);
  await expect(heading(reopened)).toHaveText("Translate selected text");
  await expect(status(reopened)).toHaveText("Downloading…");
  await expect(status(reopened)).toHaveText("Nook is ready to use", { timeout: 10_000 });
  await expect.poll(async () => (await bubble(article))?.status).toMatch(/^Translated/);
  // With everything downloaded, there is nothing to choose.
  await reopened.reload();
  await expect(heading(reopened)).toHaveText("Translate selected text");
  await expect(status(reopened)).toHaveText("Nook is ready to use");
});

test("a failed download says why, and can be tried again or changed to another model", async ({
  page,
  extensionId,
}) => {
  await open(page, extensionId);
  await failNextLoad(page, "network|Failed to fetch");
  await button(page, "Next").click();
  await expect(status(page)).toContainText("The model's files couldn't be downloaded.");
  await failNextLoad(page, "gpu-memory|The WebGPU device was lost");
  await button(page, "Try again").click();
  await expect(status(page)).toContainText("switch to the Basic model");
  await button(page, "Back").click();
  // Everything but the other summary models has arrived by now.
  await expect(page.locator("#models .size")).toHaveText(["0.4 GB download", "Downloaded", "2.4 GB download"]);
  await page.getByRole("radio", { name: /Basic/ }).check();
  await button(page, "Next").click();
  await expect(status(page)).toHaveText("Nook is ready to use", { timeout: 10_000 });
});

test("when only the translator's download fails, the first step still says how much is to come", async ({
  page,
  extensionId,
}) => {
  await open(page, extensionId);
  await failNextLoad(page, "network|Failed to fetch|Hy");
  await button(page, "Next").click();
  await expect(status(page)).toContainText("couldn't be downloaded");
  await button(page, "Back").click();
  await expect(page.locator("#models .size").nth(1)).toHaveText("Downloaded");
  await expect(status(page)).toContainText("The download also includes 1.0 GB");
});

test("trying a failed download again keeps the model chosen in the settings meanwhile", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await open(page, extensionId);
  await failNextLoad(page, "gpu-memory|The WebGPU device was lost");
  await button(page, "Next").click();
  await expect(status(page)).toContainText("switch to the Basic model");
  await settings(serviceWorker, { model: "Qwen3.5-0.8B" });
  await button(page, "Try again").click();
  await expect(status(page)).toHaveText("Nook is ready to use", { timeout: 10_000 });
  expect((await storedSettings(serviceWorker)).model).toBe("Qwen3.5-0.8B");
});

test("the settings keep saying why a download failed until it is tried again", async ({ page, extensionId }) => {
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await failNextLoad(page, "gpu-memory|The WebGPU device was lost");
  await button(page, "Download").click();
  const modelStatus = page.locator("#model-status");
  await expect(modelStatus).toContainText("switch to the Basic model");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  // Long enough for the check that follows to answer.
  await page.waitForTimeout(500);
  await expect(modelStatus).toContainText("switch to the Basic model");
  await button(page, "Try again").click();
  await expect(modelStatus).toHaveText(READY);
});

test("pressing Next before Nook knows what is downloaded still starts the download", async ({ page, extensionId }) => {
  await open(page, extensionId);
  const checking = await slowNextCheck(page);
  await page.reload();
  await checking();
  await button(page, "Next").click();
  await expect(status(page)).toHaveText("Nook is ready to use");
  // The slow check has answered by now, and changed nothing.
  await page.waitForTimeout(1500);
  await expect(heading(page)).toHaveText("Translate selected text");
  await expect(status(page)).toHaveText("Nook is ready to use");
});

test("without WebGPU, the setup says so and has nothing to download", async ({ page, extensionId, serviceWorker }) => {
  // The model host remembers what the GPU offers, so close the one the install's setup page opened.
  await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => {}));
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await noWebGPU(page);
  await open(page, extensionId);
  // Pressed before Nook has looked, Next comes back to say so.
  await page.evaluate(() => {
    const next = document.querySelector("#next") as HTMLButtonElement;
    if (next.textContent === "Next") next.click();
  });
  await expect(page.locator("#intro")).toContainText("need WebGPU");
  await expect(page.locator("#models")).toBeHidden();
  await expect(button(page, "Done")).toBeVisible();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.locator("#model-status")).toContainText("need WebGPU");
  await expect(page.locator("#models")).toBeHidden();
  await expect(page.locator("#idle")).toBeHidden();
});

test("with another model downloaded than the chosen one, the setup leaves it to the settings", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await settings(serviceWorker, { model: "Qwen3.5-4B" });
  await open(page, extensionId);
  await expect(page).toHaveURL(/\/options\.html#model$/);
  await expect(page.locator("#model-status")).toContainText("This model isn't downloaded yet");
});

test("the settings link to the steps that show how to use Nook, without the download", async ({
  context,
  page,
  extensionId,
}) => {
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  const opened = context.waitForEvent("page");
  await page.getByRole("link", { name: "How to use Nook" }).click();
  const how = await opened;
  await expect(heading(how)).toHaveText("Translate selected text");
  await expect(how.getByRole("img", { name: "Step 1 of 3" })).toBeVisible();
  await expect(status(how)).toBeEmpty();
  await expect(button(how, "Back")).toBeHidden();
  await button(how, "Next").click();
  await button(how, "Next").click();
  await pressDone(how);
});

test("an open settings page shows the model chosen on the setup page", async ({ page, extensionId, serviceWorker }) => {
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.getByRole("radio", { name: /Recommended/ })).toBeChecked();
  await settings(serviceWorker, { model: "Qwen3.5-0.8B" });
  // Headless pages always count as visible, so coming back to the tab is announced by hand.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("radio", { name: /Basic/ })).toBeChecked();
});
