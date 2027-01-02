// Helpers for the translation tests: reading the bubble and the page
// indicator, changing settings, and running Translate selection and
// Translate page on a test page.
import type { CDPSession, Page, Worker } from "@playwright/test";
import type { Settings } from "../../extension/core/settings";
import { CACHE, FAIL_NEXT_LOAD, HOLD_DOWNLOADS, NO_WEBGPU, SLOW_NEXT_CHECK } from "./fake-engine-keys";
import { expect } from "./fixtures";

type Node = {
  nodeType: number;
  nodeValue: string;
  backendNodeId: number;
  attributes?: string[];
  children?: Node[];
  shadowRoots?: Node[];
};

const classOf = (node: Node) => {
  const attributes = node.attributes ?? [];
  return attributes.includes("class") ? (attributes[attributes.indexOf("class") + 1] ?? "") : "";
};
const find = (node: Node, className: string): Node | undefined => {
  if (classOf(node).split(" ").includes(className)) return node;
  for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
    const found = find(child, className);
    if (found) return found;
  }
};
const textOf = (node: Node | undefined): string =>
  node ? (node.nodeType === 3 ? node.nodeValue : (node.children ?? []).map(textOf).join("")) : "";
const hidden = (node: Node | undefined) => node?.attributes?.includes("hidden") ?? true;

/**
 * Nook's panels sit in closed shadow roots, which page scripts and
 * Playwright selectors can't see into, so these read and click them through
 * the DevTools protocol, which can.
 */
async function panel(page: Page, className: string, then?: (cdp: CDPSession, panel: Node) => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = (await cdp.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: Node };
    const found = find(root, className);
    if (found && then) await then(cdp, found);
    return found;
  } finally {
    await cdp.detach();
  }
}

/** Runs `fn` with `this` set to the node, and returns what it returns. */
async function callOn(cdp: CDPSession, node: Node, fn: string) {
  const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node.backendNodeId });
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: fn,
    returnByValue: true,
  });
  if (exceptionDetails)
    throw new Error(`In the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value;
}

/** The bubble's status line and text. */
export async function bubble(page: Page): Promise<{ status: string; text: string } | null> {
  const found = await panel(page, "bubble");
  // A translation is in .text; a summary, in lines, in .lines.
  return found
    ? { status: textOf(find(found, "status")), text: textOf(find(found, "text")) || textOf(find(found, "lines")) }
    : null;
}

/** The page translation indicator's status line and the label of its button, if one shows. */
export async function indicator(page: Page): Promise<{ status: string; action?: string } | null> {
  const found = await panel(page, "indicator");
  if (!found) return null;
  const action = find(found, "action");
  return { status: textOf(find(found, "status")), action: hidden(action) ? undefined : textOf(action) };
}

/**
 * What a panel looks like in the light scheme, from core/theme/tokens.css:
 * --nook-surface behind it and --nook-border-strong around it. When the
 * tokens don't reach the shadow root, the background reads transparent and
 * the border falls back to the text colour.
 */
export const PANEL_COLORS = { background: "rgb(255, 252, 246)", border: "rgb(140, 127, 108)" };

/** A panel's computed background and border colours, or null with no such panel. */
export async function panelColors(page: Page, className: "bubble" | "indicator") {
  let colors: typeof PANEL_COLORS | null = null;
  await panel(page, className, async (cdp, found) => {
    colors = await callOn(
      cdp,
      found,
      "function () { const s = getComputedStyle(this); return { background: s.backgroundColor, border: s.borderTopColor }; }",
    );
  });
  return colors;
}

/** Presses the indicator's button. */
export async function pressIndicatorAction(page: Page) {
  const found = await panel(page, "indicator", async (cdp, indicator) => {
    const action = find(indicator, "action");
    if (!action || hidden(action)) throw new Error("The indicator shows no button");
    await callOn(cdp, action, "function () { this.click(); }");
  });
  if (!found) throw new Error("No indicator");
}

// Each setting has its own key in chrome.storage.local, as in extension/core/settings.ts.
export async function settings(serviceWorker: Worker, change: Partial<Settings>) {
  await serviceWorker.evaluate((change) => chrome.storage.local.set(change), change);
}

/** The settings as stored, without the defaults filled in. */
export async function storedSettings(serviceWorker: Worker): Promise<Partial<Settings>> {
  return serviceWorker.evaluate(() => chrome.storage.local.get(null));
}

/** The settings page's status once the chosen model, and what comes with it, are downloaded. */
export const READY = "The model is ready to use.";

/** Opens the settings page, which the tab tests use as their window into the extension, and waits until it has filled in. */
export async function openSettings(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.locator("#access-button")).toBeVisible();
  await expect(page.locator("#model-status")).not.toBeEmpty();
}

/** Opens the settings page and downloads the default model there. */
export async function download(page: Page, extensionId: string) {
  await openSettings(page, extensionId);
  await downloadModel(page);
}

/** On an open settings page, downloads the default model (the fake engine's takes a moment). */
export async function downloadModel(page: Page) {
  await page.getByRole("button", { name: "Download" }).click();
  await expect(page.locator("#model-status")).toHaveText(READY);
}

/** Opens a test page, selects its paragraph and picks Translate selection, as the page menu would. */
export async function translateOn(page: Page, serviceWorker: Worker, path: string, text?: string) {
  await page.goto(`http://example.com${path}`);
  await page.evaluate((text) => {
    const paragraph = document.querySelector("#text") as HTMLParagraphElement;
    if (text) paragraph.textContent = text;
    getSelection()?.selectAllChildren(paragraph);
  }, text);
  await pickTranslateSelection(serviceWorker, page.url());
}

/** Runs a page menu action on the tab at `url`, through the test build's hook in the service worker. */
async function pick(serviceWorker: Worker, url: string, hook: "nookTranslateSelection" | "nookTranslatePage") {
  await serviceWorker.evaluate(
    async ([url, hook]) => {
      const [tab] = await chrome.tabs.query({ url });
      await (globalThis as unknown as Record<string, (tab: unknown) => Promise<void>>)[hook]?.(tab);
    },
    [url, hook] as const,
  );
}

/** Picks Translate selection on the tab at `url`. */
export const pickTranslateSelection = (serviceWorker: Worker, url: string) =>
  pick(serviceWorker, url, "nookTranslateSelection");

/** Picks Translate page on the tab at `url`. Picked again, it shows the original. */
export const pickTranslatePage = (serviceWorker: Worker, url: string) => pick(serviceWorker, url, "nookTranslatePage");

/** Leaves the fake engine a note in its cache, from an extension page. */
async function tellFakeEngine(page: Page, key: string, note = "") {
  await page.evaluate(async ([cache, key, note]) => (await caches.open(cache)).put(key, new Response(note)), [
    CACHE,
    key,
    note,
  ] as const);
}

/** Keeps the fake engine's downloads from finishing until releaseDownloads, from an extension page. */
export const holdDownloads = (page: Page) => tellFakeEngine(page, HOLD_DOWNLOADS);

/** Lets the downloads holdDownloads kept going finish, from an extension page. */
export const releaseDownloads = (page: Page) =>
  page.evaluate(async ([cache, key]) => (await caches.open(cache)).delete(key), [CACHE, HOLD_DOWNLOADS] as const);

/** Makes the fake engine find no WebGPU, from an extension page, once the model host opens again. */
export const noWebGPU = (page: Page) => tellFakeEngine(page, NO_WEBGPU);

/** Makes the fake engine's next load of a model fail with this HostError "code|message" (see fake-engine.ts), from an extension page. */
export async function failNextLoad(page: Page, failure: string): Promise<void> {
  await tellFakeEngine(page, FAIL_NEXT_LOAD, failure);
}

/**
 * Makes the fake engine's next check of whether a model is downloaded slow,
 * from an extension page. Returns a wait for that check to start.
 */
export async function slowNextCheck(page: Page): Promise<() => Promise<void>> {
  const args = { cache: CACHE, key: SLOW_NEXT_CHECK };
  await tellFakeEngine(page, SLOW_NEXT_CHECK);
  return () =>
    expect
      .poll(() =>
        page.evaluate(async ({ cache, key }) => (await caches.match(key, { cacheName: cache })) === undefined, args),
      )
      .toBe(true);
}
