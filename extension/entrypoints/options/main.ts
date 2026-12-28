// Settings page: translation, the model and its download, and tab access.

import { loadAdvice } from "../../core/load-advice";
import { TAB_ACTIONS } from "../../core/messages";
import type { ModelFamily } from "../../core/models";
import { downloadOf, EMBEDDER, FAMILIES, findFamily, gigabytes, TRANSLATOR } from "../../core/models";
import { TABS_PERMISSION } from "../../core/permissions";
import { HostClient, HostRequestError } from "../../core/runtime/client";
import type { ModelsStatus, OffscreenMessage } from "../../core/runtime/protocol";
import { getSettings, parseSites, updateSettings } from "../../core/settings";
import { languageLabel, TARGET_LANGUAGES } from "../../features/translate/languages";

const $ = <T extends Element>(selector: string) => document.querySelector(selector) as T;
const logError = (what: string) => (error: unknown) => console.error(`Nook: ${what} failed`, error);
/** "`what` failed: why", for a status line. */
const failed = (what: string, error: unknown) =>
  `${what} failed: ${error instanceof Error ? error.message : String(error)}`;

const client = new HostClient();
const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 0);
const sizeOf = (model: Parameters<typeof downloadOf>[0]) => gigabytes(downloadOf(model));

// Translation

/** Wait after the last key press before saving the sites typed. */
const SAVE_DELAY_MS = 500;

async function showTranslation(): Promise<void> {
  const settings = await getSettings();
  const select = $<HTMLSelectElement>("#target-language");
  const codes: string[] = [...TARGET_LANGUAGES];
  // Keep a language set before this list changed, so the page shows the truth.
  if (!codes.includes(settings.targetLanguage)) codes.unshift(settings.targetLanguage);
  select.replaceChildren(
    ...codes.map((code) => new Option(languageLabel(code), code, false, code === settings.targetLanguage)),
  );
  select.addEventListener("change", () => {
    updateSettings({ targetLanguage: select.value }).catch(logError("saving the language"));
  });

  // The sites save as they are typed, like every other setting here, and say so
  // after each pause. Leaving the box tidies them to site names; doing that
  // while typing would rewrite the text under the cursor.
  const sites = $<HTMLTextAreaElement>("#excluded-sites");
  const saved = $<HTMLElement>("#sites-saved");
  sites.value = settings.excludedSites.join("\n");
  // The list as last saved, so an edit that leaves the same sites writes nothing.
  let stored = sites.value;
  let pending: ReturnType<typeof setTimeout> | undefined;
  /** Saves the sites typed, if they changed, and says so. Resolves to the tidied list, or undefined when saving failed. */
  const save = async (): Promise<string | undefined> => {
    clearTimeout(pending);
    const excludedSites = parseSites(sites.value);
    const list = excludedSites.join("\n");
    if (list !== stored) {
      // Counted as saved from the start, so text put back to the old list while this runs saves too.
      const before = stored;
      stored = list;
      try {
        await updateSettings({ excludedSites });
      } catch (error) {
        if (stored === list) stored = before;
        saved.textContent = failed("Saving the sites", error);
        return undefined;
      }
    }
    // Text typed while the save ran isn't saved yet; its own save says so.
    if (parseSites(sites.value).join("\n") === list) saved.textContent = "Saved.";
    return list;
  };
  sites.addEventListener("input", () => {
    saved.textContent = "";
    clearTimeout(pending);
    pending = setTimeout(() => void save(), SAVE_DELAY_MS);
  });
  sites.addEventListener("change", async () => {
    const typed = sites.value;
    const list = await save();
    if (list === undefined) return;
    // Leave alone text typed while the save ran; it saves in turn.
    if (sites.value === typed) sites.value = list;
  });
  // Sites typed just before the page is hidden or closed are saved then, without waiting for
  // the pause: hidden is the last moment a page can count on.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void save();
  });
}

// Model

const modelStatus = $<HTMLParagraphElement>("#model-status");
const progress = $<HTMLProgressElement>("#download-progress");
const downloadButton = $<HTMLButtonElement>("#download");
const deleteButton = $<HTMLButtonElement>("#delete");
const modelChoice = $<HTMLFieldSetElement>("#models");
const idleField = $<HTMLDivElement>("#idle");
const idleMinutes = $<HTMLSelectElement>("#idle-minutes");
/** Set while a download or delete runs; the model can't change meanwhile. */
let busy = false;
/**
 * Counts the checks of the model's state, and the downloads and deletes,
 * so a check overtaken by a newer one, or by a download, is dropped.
 */
let checks = 0;

async function showModels(): Promise<void> {
  const settings = await getSettings();
  for (const family of FAMILIES) {
    const label = document.createElement("label");
    label.className = "choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "model";
    radio.value = family.id;
    radio.checked = family.id === settings.model;
    radio.addEventListener("change", async () => {
      try {
        await updateSettings({ model: family.id });
      } catch (error) {
        // Show the model still chosen, so the buttons and the radios agree.
        const chosen = await chosenFamily();
        for (const each of modelChoice.querySelectorAll<HTMLInputElement>("input[type=radio]"))
          each.checked = each.value === chosen.id;
        modelStatus.textContent = failed("Saving the model choice", error);
        return;
      }
      await refreshModel();
    });
    const text = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = family.label;
    const detail = document.createElement("span");
    detail.className = "detail";
    detail.dataset.family = family.id;
    text.append(name, ` (${sizeOf(family)}). ${family.note}`, detail);
    label.append(radio, text);
    modelChoice.append(label);
  }
  idleMinutes.value = String(settings.idleMinutes);
  idleMinutes.addEventListener("change", () => {
    const minutes = Number(idleMinutes.value);
    updateSettings({ idleMinutes: minutes }).catch(logError("saving the idle time"));
    // An open model host learns the new time now; a closed one reads it when it opens.
    chrome.runtime.sendMessage({ type: "offscreen:idle-minutes", minutes } satisfies OffscreenMessage).catch(() => {});
  });
  await refreshModel();
}

/**
 * Shows whether the chosen model is downloaded, and offers the download or
 * the delete. `failure`, when given, is shown in place of the status.
 */
async function refreshModel(failure?: string): Promise<void> {
  if (busy) return;
  const check = ++checks;
  const overtaken = () => check !== checks;
  const family = await chosenFamily();
  let status: ModelsStatus;
  try {
    status = await client.request({ type: "models" }).result;
  } catch (error) {
    if (overtaken()) return;
    downloadButton.hidden = deleteButton.hidden = true;
    const noWebGPU = error instanceof HostRequestError && error.code === "no-webgpu";
    // Without WebGPU no model can run, so there is nothing to pick, download or free.
    modelChoice.hidden = idleField.hidden = noWebGPU;
    modelStatus.textContent = noWebGPU
      ? `${loadAdvice("no-webgpu")} Group tabs still groups by site, and the other tab tools work as usual.`
      : (failure ?? explain("Checking the model", error, family));
    return;
  }
  // A check started before the user picked another model, or pressed Download, is out of date.
  if (overtaken()) return;
  // WebGPU answered this time, so what an earlier failed check hid comes back.
  modelChoice.hidden = idleField.hidden = false;
  for (const each of status.families) {
    const detail = document.querySelector(`.detail[data-family="${CSS.escape(each.family)}"]`);
    if (detail) detail.textContent = each.downloaded ? " Downloaded." : "";
  }
  const chosen = status.families.find((each) => each.family === family.id);
  // A download started before this page opened keeps going; show its progress again.
  if (chosen?.downloading) return void downloadModel(family);
  const downloaded = chosen?.downloaded ?? false;
  // Two more models come with the family: one can be missing on its own when the family was downloaded
  // by a version of Nook that didn't have it yet, or when its part of the download failed.
  const companions = [
    { model: TRANSLATOR, here: status.translatorDownloaded, use: "which translates" },
    { model: EMBEDDER, here: status.embedderDownloaded, use: "which finds the tabs that go together" },
  ];
  const missing = companions.filter(({ here }) => !here);
  // A download that failed part-way can leave them with no family to go with; deleting then
  // removes them, and whatever came of the family.
  const families = status.families.filter((each) => each.downloaded).length;
  const strays = families > 0 ? [] : companions.filter(({ here }) => here);
  const withUses = (list: typeof companions) =>
    list.map(({ model, use }) => `${model.label} (${sizeOf(model)}), ${use}`).join(", and ");
  const names = (list: typeof companions) => list.map(({ model }) => model.label).join(" and ");
  const sizes = missing.map(({ model }) => downloadOf(model));
  let text: string;
  if (downloaded && missing.length > 0) {
    text = `${family.label} is downloaded. Nook also needs ${withUses(missing)}.`;
    downloadButton.textContent = `Download ${names(missing)} (${gigabytes(sum(sizes))})`;
  } else if (downloaded) {
    text = `${family.label} is downloaded and ready.`;
    downloadButton.textContent = `Load ${family.label} again`;
  } else {
    text = `${family.label} isn't downloaded yet. Summaries and grouping tabs by topic need it.`;
    if (missing.length > 0) text += ` The download includes ${withUses(missing)}.`;
    if (strays.length > 0) {
      text += ` ${names(strays)} ${strays.length > 1 ? "are" : "is"} already here. Deleting also removes any part of ${family.label} that was downloaded.`;
    }
    downloadButton.textContent = `Download ${family.label} (${gigabytes(sum([downloadOf(family), ...sizes]))})`;
  }
  modelStatus.textContent = failure ?? text;
  // A load can fail after every file is cached (out of GPU memory, for one), so a failure
  // always offers to try again; the download then only loads.
  downloadButton.hidden = downloaded && missing.length === 0 && failure === undefined;
  deleteButton.hidden = !downloaded && strays.length === 0;
  // The last family takes the others with it, so the button says so.
  const last = families === 1 && missing.length < companions.length;
  deleteButton.textContent = `Delete ${strays.length > 0 ? names(strays) : last ? "all models" : family.label}`;
}

/** What went wrong, in words: advice when the user can act on it, else `what` failed and why. */
function explain(what: string, error: unknown, family: ModelFamily): string {
  const message = error instanceof Error ? error.message : String(error);
  const { code = undefined, model = family.id } = error instanceof HostRequestError ? error : {};
  // Only a model the user picks has a lighter one to advise.
  return loadAdvice(code, message, model, "above") ?? failed(what, error);
}

/** The model chosen in settings, which getSettings keeps to a model in the list. */
const chosenFamily = async () => findFamily((await getSettings()).model) as ModelFamily;

async function run(what: string, work: () => Promise<unknown>, family: ModelFamily): Promise<void> {
  busy = true;
  checks++;
  // The model can't change while its download or delete runs, so the advice fits the model shown after.
  downloadButton.disabled = deleteButton.disabled = modelChoice.disabled = true;
  let failure: string | undefined;
  try {
    await work();
  } catch (error) {
    failure = explain(what, error, family);
  } finally {
    busy = false;
    downloadButton.disabled = deleteButton.disabled = modelChoice.disabled = false;
    progress.hidden = true;
  }
  // The buttons come back either way, so a failed download can be tried again.
  await refreshModel(failure);
}

/** Starts the family's download, or follows the one already under way, showing its progress. */
async function downloadModel(family: ModelFamily): Promise<void> {
  downloadButton.hidden = deleteButton.hidden = true;
  progress.value = 0;
  progress.hidden = false;
  modelStatus.textContent = "Downloading…";
  await run(
    "The download",
    () =>
      client.request(
        { type: "download", family: family.id },
        {
          // The bar moves with every update, but the status, a live region that screen readers
          // read out, changes only every 10%, and no tooltip changes while hovered.
          onProgress: (_text, fraction) => {
            progress.value = fraction;
            const status = `Downloading: ${Math.floor(fraction * 10) * 10}%. It keeps going if you close this page.`;
            if (modelStatus.textContent !== status) modelStatus.textContent = status;
          },
        },
      ).result,
    family,
  );
}

/**
 * The pressed button is hidden while its work runs, which drops keyboard
 * focus to the page; once done, give it to the button now shown.
 */
function refocus(): void {
  if (document.activeElement !== document.body) return;
  const shown = [downloadButton, deleteButton].find((button) => !button.hidden);
  shown?.focus();
}

downloadButton.addEventListener("click", async () => {
  await downloadModel(await chosenFamily());
  refocus();
});

deleteButton.addEventListener("click", async () => {
  const family = await chosenFamily();
  modelStatus.textContent = "Deleting…";
  await run("Deleting", () => client.request({ type: "delete", family: family.id }).result, family);
  refocus();
});

// Tab access

const access = $<HTMLParagraphElement>("#access");
const accessButton = $<HTMLButtonElement>("#access-button");
let granted = false;

async function showAccess(): Promise<void> {
  granted = await chrome.permissions.contains(TABS_PERMISSION);
  access.textContent = granted
    ? "Nook can read your tabs' addresses and titles. It needs this to find duplicates and group by site, and nothing leaves this device."
    : "Nook asks to read your tabs' addresses and titles the first time you use a tab tool.";
  accessButton.textContent = granted ? "Remove tab access" : "Allow tab access";
  accessButton.hidden = false;
}

accessButton.addEventListener("click", () => {
  // The request must be the first call in the click handler, or the click no
  // longer counts as a user gesture. The permission listeners below update
  // the page once access changes.
  const change = granted ? chrome.permissions.remove(TABS_PERMISSION) : chrome.permissions.request(TABS_PERMISSION);
  change.catch(logError("changing tab access"));
});

// Shortcuts

/** Commands in the order the page lists them; the browser lists them alphabetically. */
const COMMAND_ORDER = ["translate-selection", "translate-page", "summarize", ...TAB_ACTIONS];

async function showShortcuts(): Promise<void> {
  const commands = (await chrome.commands.getAll()).filter(
    (c) => c.name !== undefined && COMMAND_ORDER.includes(c.name),
  );
  commands.sort((a, b) => COMMAND_ORDER.indexOf(a.name ?? "") - COMMAND_ORDER.indexOf(b.name ?? ""));
  $<HTMLDListElement>("#shortcuts").replaceChildren(
    ...commands.flatMap((command) => {
      const key = document.createElement("dt");
      key.textContent = command.shortcut || "Not set";
      const what = document.createElement("dd");
      what.textContent = command.description ?? "";
      return [key, what];
    }),
  );
}

$("#change-shortcuts").addEventListener("click", () => {
  // A page can't link to browser pages, but it can open one in a new tab.
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" }).catch(logError("opening shortcut settings"));
});

const refreshAccess = () => showAccess().catch(logError("reading tab access"));
chrome.permissions.onAdded.addListener(refreshAccess);
chrome.permissions.onRemoved.addListener(refreshAccess);
refreshAccess();
const refreshShortcuts = () => showShortcuts().catch(logError("listing shortcuts"));
// Shortcuts are changed on the browser's own page, which Change shortcuts opens
// in another tab, so list them again whenever this page comes back into view.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshShortcuts();
});
refreshShortcuts();
showTranslation().catch(logError("showing translation settings"));
showModels().catch(logError("showing the model"));
