// Setup page: opened once when Nook is installed, and again when a feature
// needs a model that isn't downloaded. Step 1 picks the model and starts its
// download, which goes on in the background while the other steps show how to
// use Nook. With #how in its address (the settings page's link), it shows
// only those steps.

import { explainFailure, NO_WEBGPU } from "../../core/load-advice";
import {
  companionsMB,
  downloadOf,
  FAMILIES,
  findFamily,
  gigabytes,
  type ModelFamily,
  missingMB,
} from "../../core/models";
import { HostClient, HostRequestError } from "../../core/runtime/client";
import type { ModelsStatus } from "../../core/runtime/protocol";
import { getSettings, updateSettings } from "../../core/settings";

const $ = <T extends Element>(selector: string) => document.querySelector(selector) as T;
const logError = (what: string) => (error: unknown) => console.error(`Nook: ${what} failed`, error);

const steps = [...document.querySelectorAll<HTMLElement>("main > section")];
const back = $<HTMLButtonElement>("#back");
const next = $<HTMLButtonElement>("#next");
const dots = $<HTMLElement>("#dots");
const status = $<HTMLElement>("#status");
const progress = $<HTMLProgressElement>("#progress");
const retry = $<HTMLButtonElement>("#retry");

/** Only the steps that show how to use Nook, with nothing to download. */
const howOnly = location.hash === "#how";

type Download = { state: "none" | "running" | "ready" | "unsupported" } | { state: "failed"; why: string };

let download: Download = { state: "none" };
/** The model picked here, until the settings have it. */
let unsaved: ModelFamily | undefined;
/** What Next downloads besides the model picked, in MB. */
let companions = companionsMB();
let step = howOnly ? 2 : 1;

const client = new HostClient();

/** The first step Back can reach: the model can't change once its download runs or is done. */
const firstStep = () => (howOnly || download.state === "running" || download.state === "ready" ? 2 : 1);
/** Nothing more to show: the last step, or a device that can't run a model. */
const atEnd = () => step === steps.length || download.state === "unsupported";

function statusText(): string {
  const more =
    step === 1 && companions > 0 ? ` also includes ${gigabytes(companions)} for translation and tab groups.` : "";
  if (download.state === "failed") return more ? `${download.why} The download${more}` : download.why;
  if (download.state === "ready") return "Nook is ready to use";
  if (download.state === "running")
    return step === steps.length ? "Still downloading. This will continue if you close the page." : "Downloading…";
  if (step !== 1 || download.state !== "none") return "";
  return `The download starts when you click Next.${more && ` It${more}`}`;
}

function render(): void {
  for (const [i, each] of steps.entries()) each.hidden = i + 1 !== step;
  back.hidden = step <= firstStep();
  next.textContent = atEnd() ? "Done" : "Next";
  // The status is a live region, so leave it alone when the text is the same.
  const text = statusText();
  if (status.textContent !== text) status.textContent = text;
  progress.hidden = download.state !== "running";
  retry.hidden = download.state !== "failed" || step === 1;
  dots.hidden = download.state === "unsupported";
  const skipped = howOnly ? 1 : 0;
  dots.replaceChildren(
    ...steps.slice(skipped).map((each) => {
      const dot = document.createElement("span");
      dot.classList.toggle("current", !each.hidden);
      return dot;
    }),
  );
  dots.ariaLabel = `Step ${step - skipped} of ${steps.length - skipped}`;
}

/** Shows a step, and moves focus to its heading so a screen reader reads it. */
function show(to: number): void {
  step = to;
  render();
  steps[to - 1]?.querySelector("h1")?.focus();
}

/** No model can run here, so there is nothing to choose or download: step 1 says so, with what still works. */
function showUnsupported(): void {
  $<HTMLElement>("#choose").hidden = true;
  $("#intro").textContent = NO_WEBGPU;
  download = { state: "unsupported" };
  show(1);
}

const isNoWebGPU = (error: unknown) => error instanceof HostRequestError && error.code === "no-webgpu";

/** Saves the model picked here, if it isn't yet, and returns the chosen one: the settings page can change it too. */
async function chosenFamily(): Promise<ModelFamily> {
  if (unsaved) await updateSettings({ model: unsaved.id });
  unsaved = undefined;
  return findFamily((await getSettings()).model) as ModelFamily;
}

/** Starts the download of the chosen model, or of the one given, or follows it when already under way. It keeps going if this page closes. */
async function follow(running?: ModelFamily): Promise<void> {
  download = { state: "running" };
  progress.value = 0;
  let family = running;
  try {
    family ??= await chosenFamily();
    await client.request(
      { type: "download", family: family.id },
      {
        onProgress: (_text, fraction) => {
          progress.value = fraction;
        },
      },
    ).result;
    download = { state: "ready" };
  } catch (error) {
    if (isNoWebGPU(error)) return showUnsupported();
    download = { state: "failed", why: explainFailure("The download", error, family) };
    // Part of it may have arrived, so another choice can now be a smaller download.
    refreshSizes().catch(logError("checking the models"));
  }
  render();
}

const refreshSizes = async () => showSizes(await client.request({ type: "models" }).result);

function showFamilies(chosen: string): void {
  $("#models").append(
    ...FAMILIES.map((family) => {
      const card = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "model";
      radio.value = family.id;
      radio.checked = family.id === chosen;
      const name = document.createElement("strong");
      name.textContent = family.name;
      const model = document.createElement("span");
      model.className = "model";
      model.textContent = family.label;
      const size = document.createElement("span");
      size.className = "size";
      const note = document.createElement("span");
      note.textContent = family.note;
      // Read out as its name, then the rest, rather than as one long name.
      radio.ariaLabelledByElements = [name];
      radio.ariaDescribedByElements = [model, size, note];
      card.append(radio, name, model, size, note);
      return card;
    }),
  );
}

/** Each card gives the model's own size; the status line gives that of the models that come with it. */
function showSizes(here?: ModelsStatus): void {
  for (const [i, size] of document.querySelectorAll("#models .size").entries()) {
    const family = FAMILIES[i] as ModelFamily;
    const downloaded = here?.families.some((each) => each.family === family.id && each.downloaded);
    size.textContent = downloaded ? "Downloaded" : `${gigabytes(downloadOf(family))} download`;
  }
  companions = companionsMB(here);
  render();
}

/** Looks at what is downloaded already, for a page opened after the first time. */
async function check(chosen: string): Promise<void> {
  // These steps only follow a download, which keeps the model host open, so don't start it for them.
  const host = { contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] };
  if (howOnly && (await chrome.runtime.getContexts(host)).length === 0) return;
  let here: ModelsStatus;
  try {
    here = await client.request({ type: "models" }).result;
  } catch (error) {
    if (!isNoWebGPU(error)) throw error;
    if (!howOnly) showUnsupported();
    return;
  }
  // The user pressed Next before this answered.
  if (download.state !== "none") return;
  // The settings can start more than one; the chosen model's is the one to wait for.
  const downloading = here.families.filter((each) => each.downloading);
  const running = downloading.find((each) => each.family === chosen) ?? downloading[0];
  const family = running && findFamily(running.family);
  if (family) {
    void follow(family);
    return show(2);
  }
  if (howOnly) return;
  if (!here.families.some((each) => each.downloaded)) return showSizes(here);
  // With only part of the models missing, the settings page says which and offers just that.
  if (missingMB(findFamily(chosen) as ModelFamily, here) > 0) return location.replace("/options.html#model");
  download = { state: "ready" };
  show(2);
}

/** Closes this tab, after opening a new one if it is the window's last, so the window stays. */
async function close(): Promise<void> {
  const [tab, tabs] = await Promise.all([chrome.tabs.getCurrent(), chrome.tabs.query({ currentWindow: true })]);
  if (tabs.length === 1) await chrome.tabs.create({});
  if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
}

$("#setup").addEventListener("submit", (event) => {
  event.preventDefault();
  if (atEnd()) return void close().catch(logError("closing the setup page"));
  if (step === 1) {
    unsaved = findFamily($<HTMLInputElement>("#models input:checked").value);
    void follow();
  }
  show(step + 1);
});
back.addEventListener("click", () => show(step - 1));
retry.addEventListener("click", () => {
  if (download.state !== "failed") return;
  void follow();
  // The pressed button hides, which would drop focus to the page.
  next.focus();
  render();
});

const { model } = await getSettings();
showFamilies(model);
showSizes();
check(model).catch(logError("checking the models"));
