// Summarize selection and Summarize page, against the scripted fake engine
// (tests/e2e/fake-engine.ts), whose summary is "Summary: " and the text's
// first five words, upper-cased, and whose notes on a part name the part.
import type { Page, Worker } from "@playwright/test";
import type { SummarizeTarget } from "../../extension/core/messages";
import { expect, nookTest as test } from "./fixtures";
import { bubble, download, settings } from "./translate-helpers";

test.beforeEach(async ({ serviceWorker }) => {
  await settings(serviceWorker, { targetLanguage: "en" });
});

/** Runs Summarize on the tab at `url`, through the test build's hook, as a menu or the shortcut would. */
async function summarizeOn(serviceWorker: Worker, page: Page, target: SummarizeTarget) {
  await serviceWorker.evaluate(
    async ([url, target]) => {
      const [tab] = await chrome.tabs.query({ url });
      const hook = (globalThis as unknown as Record<string, (tab: unknown, target: string) => Promise<void>>)
        .nookSummarize;
      await hook?.(tab, target);
    },
    [page.url(), target] as const,
  );
}

const LONG_TEXT = "Le chat dort sur le canapé depuis ce matin, et personne ne veut le réveiller. ".repeat(5);

/** Opens the test page with a paragraph of `text`, selected. */
async function selectOn(page: Page, text: string) {
  await page.goto("http://example.com/french");
  await page.evaluate((text) => {
    const paragraph = document.querySelector("#text") as HTMLParagraphElement;
    paragraph.textContent = text;
    getSelection()?.selectAllChildren(paragraph);
  }, text);
}

test("Summarize selection shows the selection's summary in the bubble", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await selectOn(page, LONG_TEXT);
  await summarizeOn(serviceWorker, page, "selection");
  await expect
    .poll(() => bubble(page))
    .toEqual({ status: "Summary of the selection", text: "Summary: LE CHAT DORT SUR LE" });
});

test("a short selection isn't summarized", async ({ page, serviceWorker }) => {
  await selectOn(page, "Le chat dort.");
  await summarizeOn(serviceWorker, page, "selection");
  await expect.poll(async () => (await bubble(page))?.status).toBe("This is short already.");
});

test("Summarize page reads only the article, in parts, and summarizes their notes", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/long");
  await summarizeOn(serviceWorker, page, "page");
  await expect
    .poll(() => bubble(page), { timeout: 15_000 })
    .toEqual({ status: "Summary of the page", text: "Summary: • NOTES ON PART 1" });
});

test("the shortcut summarizes the page when nothing, or only a word, is selected", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/english");
  await summarizeOn(serviceWorker, page, "either");
  await expect
    .poll(() => bubble(page))
    .toEqual({ status: "Summary of the page", text: "Summary: THE CAT HAS BEEN ASLEEP" });
  await page.getByText("cat", { exact: false }).first().dblclick();
  await summarizeOn(serviceWorker, page, "either");
  await expect
    .poll(() => bubble(page))
    .toEqual({ status: "Summary of the page", text: "Summary: THE CAT HAS BEEN ASLEEP" });
});

test("summarizing before the model is downloaded opens the download step", async ({ context, page, serviceWorker }) => {
  const opened = context.waitForEvent("page", (p) => p.url().endsWith("/options.html#model"));
  await page.goto("http://example.com/english");
  await summarizeOn(serviceWorker, page, "page");
  await opened;
  await expect.poll(async () => (await bubble(page))?.status).toContain("needs to download its language model");
});
