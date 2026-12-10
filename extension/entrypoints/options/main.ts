// Settings page: translation, the model and its download, and tab access.

import { loadAdvice } from "../../core/load-advice";
import { TAB_ACTIONS } from "../../core/messages";
import type { ModelFamily } from "../../core/models";
import { downloadOf, FAMILIES, findFamily, gigabytes } from "../../core/models";
import { TABS_PERMISSION } from "../../core/permissions";
import { HostClient, HostRequestError } from "../../core/runtime/client";
import type { ModelStatus, OffscreenMessage } from "../../core/runtime/protocol";
import { getSettings, updateSettings } from "../../core/settings";
import { languageLabel, TARGET_LANGUAGES } from "../../features/translate/languages";

const $ = <T extends Element>(selector: string) => document.querySelector(selector) as T;
const logError = (what: string) => (error: unknown) => console.error(`Nook: ${what} failed`, error);

const client = new HostClient();
const sizeOf = (family: ModelFamily) => gigabytes(downloadOf(family));

// Translation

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

  const sites = $<HTMLTextAreaElement>("#excluded-sites");
  sites.value = settings.excludedSites.join("\n");
  $<HTMLFormElement>("#sites-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const excludedSites = sites.value
      .split("\n")
      .map((line) => line.trim().toLowerCase())
      .filter(Boolean)
      // Accept a pasted address, with or without its scheme, as well as a bare site.
      .map((line) => URL.parse(line.includes("://") ? line : `https://${line}`)?.hostname || line);
    await updateSettings({ excludedSites });
    sites.value = excludedSites.join("\n");
    $("#sites-saved").textContent = "Saved.";
  });
}

// Model

const modelStatus = $<HTMLParagraphElement>("#model-status");
const progress = $<HTMLProgressElement>("#download-progress");
const downloadButton = $<HTMLButtonElement>("#download");
const deleteButton = $<HTMLButtonElement>("#delete");
const modelChoice = $<HTMLFieldSetElement>("#models");
let busy = false;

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
      await updateSettings({ model: family.id });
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
  $<HTMLSelectElement>("#idle-minutes").value = String(settings.idleMinutes);
  $<HTMLSelectElement>("#idle-minutes").addEventListener("change", (event) => {
    const idleMinutes = Number((event.target as HTMLSelectElement).value);
    updateSettings({ idleMinutes }).catch(logError("saving the idle time"));
    // An open model host learns the new time now; a closed one reads it when it opens.
    chrome.runtime
      .sendMessage({ type: "offscreen:idle-minutes", minutes: idleMinutes } satisfies OffscreenMessage)
      .catch(() => {});
  });
  await refreshModel();
}

/**
 * Shows whether the chosen model is downloaded, and offers the download or
 * the delete. `failure`, when given, is shown in place of the status.
 */
async function refreshModel(failure?: string): Promise<void> {
  if (busy) return;
  const family = await chosenFamily();
  let statuses: ModelStatus[];
  try {
    statuses = await client.request({ type: "models" }).result;
  } catch (error) {
    downloadButton.hidden = deleteButton.hidden = true;
    const noWebGPU = error instanceof HostRequestError && error.code === "no-webgpu";
    // Without WebGPU no model can run, so there is nothing to pick or download.
    modelChoice.hidden = noWebGPU;
    modelStatus.textContent = noWebGPU
      ? "Translation and grouping by topic need WebGPU, which this browser or graphics card doesn't offer. Group tabs still groups by site, and the other tab tools work as usual."
      : (failure ?? explain("Checking the model", error, family));
    return;
  }
  for (const status of statuses) {
    const detail = document.querySelector(`.detail[data-family="${CSS.escape(status.family)}"]`);
    if (detail) detail.textContent = status.downloaded ? " Downloaded." : "";
  }
  const status = statuses.find((s) => s.family === family.id);
  // A download started before this page opened keeps going; show its progress again.
  if (status?.downloading) return void downloadModel(family);
  const downloaded = status?.downloaded ?? false;
  modelStatus.textContent =
    failure ??
    (downloaded
      ? `${family.label} is downloaded and ready.`
      : `${family.label} isn't downloaded yet. Translation needs it.`);
  // A load can fail after every file is cached (out of GPU memory, for one), so a failure
  // always offers to try again; the download then only loads.
  downloadButton.hidden = downloaded && failure === undefined;
  downloadButton.textContent = downloaded
    ? `Load ${family.label} again`
    : `Download ${family.label} (${sizeOf(family)})`;
  deleteButton.hidden = !downloaded;
  deleteButton.textContent = `Delete ${family.label}`;
}

/** What went wrong, in words: advice when the user can act on it, else `what` failed and why. */
function explain(what: string, error: unknown, family: ModelFamily): string {
  const message = error instanceof Error ? error.message : String(error);
  return (
    loadAdvice(error instanceof HostRequestError ? error.code : undefined, message, family.id, "above") ??
    `${what} failed: ${message}`
  );
}

/** The model chosen in settings, which getSettings keeps to a model in the list. */
const chosenFamily = async () => findFamily((await getSettings()).model) as ModelFamily;

async function run(what: string, work: () => Promise<unknown>, family: ModelFamily): Promise<void> {
  busy = true;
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
const COMMAND_ORDER = ["translate-selection", "translate-page", ...TAB_ACTIONS];

async function showShortcuts(): Promise<void> {
  const list = $<HTMLDListElement>("#shortcuts");
  const commands = (await chrome.commands.getAll()).filter(
    (c) => c.name !== undefined && COMMAND_ORDER.includes(c.name),
  );
  commands.sort((a, b) => COMMAND_ORDER.indexOf(a.name ?? "") - COMMAND_ORDER.indexOf(b.name ?? ""));
  for (const command of commands) {
    const key = document.createElement("dt");
    key.textContent = command.shortcut || "Not set";
    const what = document.createElement("dd");
    what.textContent = command.description ?? "";
    list.append(key, what);
  }
}

$("#change-shortcuts").addEventListener("click", () => {
  // A page can't link to browser pages, but it can open one in a new tab.
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" }).catch(logError("opening shortcut settings"));
});

const refreshAccess = () => showAccess().catch(logError("reading tab access"));
chrome.permissions.onAdded.addListener(refreshAccess);
chrome.permissions.onRemoved.addListener(refreshAccess);
refreshAccess();
showShortcuts().catch(logError("listing shortcuts"));
showTranslation().catch(logError("showing translation settings"));
showModels().catch(logError("showing the model"));
