// Translate selection and the model setup, against the scripted fake engine
// (tests/e2e/fake-engine.ts), which "translates" by upper-casing the text.

import { CACHE } from "./fake-engine-keys";
import { expect, nookTest as test } from "./fixtures";
import {
  bubble,
  download,
  failNextLoad,
  openSettings,
  PANEL_COLORS,
  panelColors,
  pickTranslateSelection,
  settings,
  slowNextCheck,
  storedSettings,
  translateOn,
} from "./translate-helpers";

test.beforeEach(async ({ serviceWorker }) => {
  await settings(serviceWorker, { targetLanguage: "en" });
});

test("the settings page downloads and deletes the model, and says the download is the only network use", async ({
  page,
  extensionId,
}) => {
  await openSettings(page, extensionId);
  await expect(page.locator("#model")).toContainText("That download is the only time Nook uses the network");
  await expect(page.locator("#model-status")).toHaveText(
    /^Qwen3\.5 2B isn't downloaded yet\. .* The download includes Hy-MT3 1\.8B \(1\.0 GB\), which translates, and Harrier 270M \(0\.2 GB\)/,
  );
  await expect(page.getByRole("radio", { name: /Qwen3\.5 2B/ })).toBeChecked();
  await expect(page.getByText(/Qwen3\.5 0\.8B.*summaries are noticeably worse/)).toBeVisible();
  await page.getByRole("button", { name: "Download Qwen3.5 2B (2.3 GB)" }).click();
  await expect(page.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
  // The pressed button hid while it worked, so keyboard focus moves to the one shown now.
  await expect(page.getByRole("button", { name: "Delete all models" })).toBeFocused();
  await page.reload();
  await expect(page.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
  await page.getByRole("button", { name: "Delete all models" }).click();
  await expect(page.locator("#model-status")).toHaveText(
    /^Qwen3\.5 2B isn't downloaded yet\. .* The download includes Hy-MT3 1\.8B \(1\.0 GB\), which translates, and Harrier 270M \(0\.2 GB\)/,
  );
});

test("translating before the model is downloaded opens the download step", async ({ context, page, serviceWorker }) => {
  const opened = context.waitForEvent("page", (p) => p.url().endsWith("/options.html#model"));
  await translateOn(page, serviceWorker, "/french");
  await opened;
  await expect.poll(async () => (await bubble(page))?.status).toContain("needs to download a model");
});

test("asking again before the model is downloaded goes back to the open settings tab rather than opening another", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  const settingsTabs = () =>
    context.pages().filter((p) => p.url().startsWith(`chrome-extension://${extensionId}/options.html`));
  const opened = context.waitForEvent("page", (p) => p.url().endsWith("/options.html#model"));
  await translateOn(page, serviceWorker, "/french");
  const setup = await opened;
  // The user scrolls elsewhere on the settings page, or reloads it without the model step's address.
  await openSettings(setup, extensionId);
  await page.bringToFront();
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(() => setup.url()).toMatch(/\/options\.html#model$/);
  expect(settingsTabs()).toHaveLength(1);
  // Two requests at once, before the page they open has loaded, still share one tab.
  await setup.close();
  const sender = await context.newPage();
  await sender.goto(`chrome-extension://${extensionId}/popup.html`);
  await sender.evaluate(() =>
    Promise.all([
      chrome.runtime.sendMessage({ type: "setup:open" }),
      chrome.runtime.sendMessage({ type: "setup:open" }),
    ]),
  );
  await expect
    .poll(() => settingsTabs().map((p) => p.url()))
    .toEqual([`chrome-extension://${extensionId}/options.html#model`]);
  await page.waitForTimeout(500);
  expect(settingsTabs()).toHaveLength(1);
});

test("a selection's translation streams into a bubble under it", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await translateOn(page, serviceWorker, "/french");
  await expect
    .poll(() => bubble(page))
    .toEqual({
      status: "Translated from French",
      text: "LE CHAT DORT SUR LE CANAPÉ DEPUIS CE MATIN, ET PERSONNE NE VEUT LE RÉVEILLER.",
    });
  // The theme's colours reach the closed shadow root: a solid panel with an edge, not see-through.
  expect(await panelColors(page, "bubble")).toEqual(PANEL_COLORS);
  // Escape closes it.
  await page.keyboard.press("Escape");
  await expect.poll(() => bubble(page)).toBeNull();
});

test("the shortcut translates text selected inside a text field", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  // A two-word selection is too short to detect, and the page says English, so ask for French.
  await settings(serviceWorker, { targetLanguage: "fr" });
  await page.goto("http://example.com/form");
  await page.evaluate(() => {
    const field = document.querySelector("#field") as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(0, 7);
  });
  // The shortcut passes no selection text; the translator must read the field's own selection.
  await pickTranslateSelection(serviceWorker, page.url());
  await expect.poll(async () => (await bubble(page))?.text).toBe("LE CHAT");
});

test("text already in the target language isn't translated", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await translateOn(page, serviceWorker, "/english");
  await expect.poll(async () => (await bubble(page))?.status).toBe("This is already in English.");
});

test("a short selection is translated even when the page says it is in the target language", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  // Too short to detect, on a page whose lang attribute says English: only the text could say it needs no translating.
  await translateOn(page, serviceWorker, "/french", "Le chat dort.");
  await expect.poll(() => bubble(page)).toEqual({ status: "Translated", text: "LE CHAT DORT." });
});

test("a reply that drifts into another script is asked for once more", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  const sentence = "Le chat stray dort sur le canapé depuis ce matin, et personne ne veut le réveiller.";
  await translateOn(page, serviceWorker, "/french", sentence);
  await expect.poll(() => bubble(page)).toEqual({ status: "Translated from French", text: sentence.toUpperCase() });
});

test("a reply that drifts again is shown with a note", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  const sentence = "Le chat lost dort sur le canapé depuis ce matin, et personne ne veut le réveiller.";
  await translateOn(page, serviceWorker, "/french", sentence);
  await expect
    .poll(() => bubble(page))
    .toEqual({
      status: "Translated from French (it may not be fully translated)",
      text: `猫${sentence.toUpperCase()}`,
    });
});

test("a reply that repeats itself is stopped", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await settings(serviceWorker, { targetLanguage: "fr" });
  await translateOn(page, serviceWorker, "/english", "Please loop around the garden and come back in time for dinner.");
  await expect
    .poll(() => bubble(page))
    .toEqual({ status: "Translated from English (stopped early: the reply began repeating itself)", text: "la" });
});

test("closing the bubble stops its reply, so the next one doesn't wait", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  // About 30 seconds of slow reply.
  await translateOn(page, serviceWorker, "/french", `Un texte très slow ${"et encore ".repeat(25)}`);
  await expect.poll(async () => (await bubble(page))?.text).not.toBe("");
  await page.keyboard.press("Escape");
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(async () => (await bubble(page))?.status, { timeout: 5_000 }).toBe("Translated from French");
});

test("with no model loaded, the model host closes well before the idle time", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  // Checking the models opens the host, and with none downloaded it loads nothing.
  await openSettings(page, extensionId);
  await expect(page.locator("#model-status")).toHaveText(
    /^Qwen3\.5 2B isn't downloaded yet\. .* The download includes Hy-MT3 1\.8B \(1\.0 GB\), which translates, and Harrier 270M \(0\.2 GB\)/,
  );
  expect(await serviceWorker.evaluate(() => chrome.offscreen.hasDocument())).toBe(true);
  await page.goto("about:blank");
  // The idle time stays at its 10-minute default.
  await expect
    .poll(() => serviceWorker.evaluate(() => chrome.offscreen.hasDocument()), { timeout: 10_000 })
    .toBe(false);
});

test("the model host closes after its idle time and opens again on demand", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("about:blank");
  await settings(serviceWorker, { idleMinutes: 0.02 });
  // The setting applies from the next time the host opens.
  await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => {}));
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(async () => (await bubble(page))?.status).toBe("Translated from French");
  await expect
    .poll(() => serviceWorker.evaluate(() => chrome.offscreen.hasDocument()), { timeout: 10_000 })
    .toBe(false);
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(async () => (await bubble(page))?.status).toBe("Translated from French");
});

test("the sites where translation is off save as they are typed, and are tidied on leaving the box", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  const stored = async () => (await storedSettings(serviceWorker)).excludedSites;
  await openSettings(page, extensionId);
  const box = page.getByRole("textbox", { name: /One site per line/ });
  await box.fill("https://News.example.org/story\nexample.com\nexample.com");
  // Saved, and said so, without leaving the box or pressing anything.
  await expect.poll(stored).toEqual(["news.example.org", "example.com"]);
  await expect(page.locator("#sites-saved")).toHaveText("Saved.");
  await expect(box).toBeFocused();
  await box.blur();
  await expect(box).toHaveValue("news.example.org\nexample.com");
  await expect(page.locator("#sites-saved")).toHaveText("Saved.");
  // Typing again takes the note away until the new list is saved.
  // Read in the same task as the typing, so a slow run can't miss the moment before the save.
  const note = await box.evaluate((box: HTMLTextAreaElement) => {
    box.value += "\nwiki.test";
    box.dispatchEvent(new Event("input"));
    return document.querySelector("#sites-saved")?.textContent;
  });
  expect(note).toBe("");
  await expect.poll(stored).toEqual(["news.example.org", "example.com", "wiki.test"]);
  await expect(page.locator("#sites-saved")).toHaveText("Saved.");
  // Sites typed just before the page closes are kept.
  await box.pressSequentially("\nlast.test");
  await page.close();
  await expect.poll(stored).toEqual(["news.example.org", "example.com", "wiki.test", "last.test"]);
});

test("a check of the model that a download overtook doesn't change what the page shows", async ({
  page,
  extensionId,
}) => {
  await openSettings(page, extensionId);
  // The check started by picking another model is slow, so the download starts before it answers.
  const checking = await slowNextCheck(page);
  await page.getByRole("radio", { name: /Qwen3\.5 0\.8B/ }).check();
  await checking();
  // Keep every status the page shows from here on.
  await page.evaluate(() => {
    const status = document.querySelector("#model-status") as HTMLElement;
    const shown: string[] = [];
    Object.assign(globalThis, { shown });
    new MutationObserver(() => shown.push(status.textContent ?? "")).observe(status, { childList: true });
  });
  await page.getByRole("button", { name: /^Download/ }).click();
  // The slow check answers mid-download (the 0.8B one takes 3 s here) and is dropped.
  await expect(page.locator("#model-status")).toHaveText("Qwen3.5 0.8B is downloaded and ready.", {
    timeout: 10_000,
  });
  const shown = await page.evaluate(() => (globalThis as unknown as { shown: string[] }).shown);
  expect(shown.filter((status) => !status.startsWith("Downloading"))).toEqual([
    "Qwen3.5 0.8B is downloaded and ready.",
  ]);
});

test("sites where translation is off show it on the badge instead", async ({ page, serviceWorker }) => {
  await settings(serviceWorker, { excludedSites: ["example.com"] });
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({}))).toBe("off");
  expect(await bubble(page)).toBeNull();
});

test("a download keeps going when the settings page closes, and shows again when it reopens", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  await settings(serviceWorker, { model: "Qwen3.5-0.8B" });
  await openSettings(page, extensionId);
  await page.getByRole("button", { name: /^Download Qwen3\.5 0\.8B/ }).click();
  await expect(page.locator("#model-status")).toHaveText(/^Downloading/);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(reopened.locator("#model-status")).toHaveText(/^Downloading/);
  await expect(reopened.locator("#download-progress")).toBeVisible();
  await expect(reopened.locator("#model-status")).toHaveText("Qwen3.5 0.8B is downloaded and ready.", {
    timeout: 10_000,
  });
});

test("an open settings page doesn't keep the model loaded, and a new idle time applies at once", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(async () => (await bubble(page))?.status).toBe("Translated from French");
  // The settings page stays open in another tab while the idle time is shortened.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
  expect(await serviceWorker.evaluate(() => chrome.offscreen.hasDocument())).toBe(true);
  // Set it the way the select does, with a time short enough for a test.
  await options.evaluate(async () => {
    await chrome.storage.local.set({ idleMinutes: 0.02 });
    await chrome.runtime.sendMessage({ type: "offscreen:idle-minutes", minutes: 0.02 }).catch(() => {});
  });
  await expect
    .poll(() => serviceWorker.evaluate(() => chrome.offscreen.hasDocument()), { timeout: 10_000 })
    .toBe(false);
});

test("runs the source has too, such as dot leaders, come through whole", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  const line = `Chapitre premier, où tout commence ${".".repeat(48)} 5`;
  await translateOn(page, serviceWorker, "/french", line);
  await expect.poll(async () => (await bubble(page))?.status).toBe("Translated from French");
  expect((await bubble(page))?.text).toBe(line.toUpperCase());
});

test("Markdown emphasis the source didn't have is left out", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await translateOn(page, serviceWorker, "/french", "Le chat dort sur le canapé depuis ce matin, en markdown.");
  await expect.poll(async () => (await bubble(page))?.status).toMatch(/^Translated/);
  expect((await bubble(page))?.text).toBe("LE CHAT DORT SUR LE CANAPÉ DEPUIS CE MATIN, EN MARKDOWN.");
});

test("a download that runs out of GPU memory says so and suggests the lighter model", async ({ page, extensionId }) => {
  await openSettings(page, extensionId);
  // The fake engine's next load fails as WebLLM's does when the GPU runs out of memory: after the files are cached.
  await failNextLoad(page, "gpu-memory|The WebGPU device was lost");
  await page.getByRole("button", { name: "Download Qwen3.5 2B (2.3 GB)" }).click();
  await expect(page.locator("#model-status")).toHaveText(
    "The graphics card stopped while loading the model, most likely because it ran out of memory. Close other tabs or apps that use it and try again, or switch to Qwen3.5 0.8B above.",
  );
  // The files are cached, so the next try only loads, and works.
  await page.getByRole("button", { name: "Load Qwen3.5 2B again" }).click();
  await expect(page.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
});

test("a download that loses the network says so", async ({ page, extensionId }) => {
  await openSettings(page, extensionId);
  await failNextLoad(page, "network|Failed to fetch");
  await page.getByRole("button", { name: "Download Qwen3.5 2B (2.3 GB)" }).click();
  await expect(page.locator("#model-status")).toContainText(
    "The model's files couldn't be downloaded. Check the network connection",
  );
  // The two that come with it came down first, so they can be deleted on their own.
  await page.getByRole("button", { name: "Delete Hy-MT3 1.8B and Harrier 270M" }).click();
  await expect(page.getByRole("button", { name: "Delete" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Download Qwen3.5 2B (2.3 GB)" })).toBeVisible();
});

test("when only the translator fails to load, the advice isn't to pick another model", async ({
  page,
  extensionId,
}) => {
  await openSettings(page, extensionId);
  await failNextLoad(page, "gpu-memory|The WebGPU device was lost|Hy");
  await page.getByRole("button", { name: "Download Qwen3.5 2B (2.3 GB)" }).click();
  await expect(page.locator("#model-status")).toHaveText(
    "The graphics card stopped while loading the model, most likely because it ran out of memory. Close other tabs or apps that use it and try again.",
  );
  // Every file is there, so trying again only loads both models.
  await page.getByRole("button", { name: "Load Qwen3.5 2B again" }).click();
  await expect(page.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
});

test("a model downloaded before Nook had a translator needs only that fetched", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.evaluate(async (name) => {
    const cache = await caches.open(name);
    for (const key of await cache.keys()) if (key.url.includes("Hy-MT3")) await cache.delete(key);
  }, CACHE);
  const opened = context.waitForEvent("page", (p) => p.url().endsWith("/options.html#model"));
  await translateOn(page, serviceWorker, "/french");
  const setup = await opened;
  await expect(setup.locator("#model-status")).toHaveText(
    "Qwen3.5 2B is downloaded. Nook also needs Hy-MT3 1.8B (1.0 GB), which translates.",
  );
  await setup.getByRole("button", { name: "Download Hy-MT3 1.8B (1.0 GB)" }).click();
  await expect(setup.locator("#model-status")).toHaveText("Qwen3.5 2B is downloaded and ready.");
  await translateOn(page, serviceWorker, "/french");
  await expect.poll(async () => (await bubble(page))?.status).toBe("Translated from French");
});
