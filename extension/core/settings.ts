// Typed settings, kept in chrome.storage.local under one key. Readers get
// the defaults for anything not set yet.
import { DEFAULT_FAMILY, findFamily } from "./models";
import { oneAtATime } from "./one-at-a-time";

export interface Settings {
  /** Language to translate into, as a primary language subtag such as "en". */
  targetLanguage: string;
  /** Model family from models/models.json. */
  model: string;
  /** Minutes without use before the model is unloaded to free GPU memory. */
  idleMinutes: number;
  /** Hostnames where Nook doesn't translate, such as "example.com" (which covers its subdomains). */
  excludedSites: string[];
}

export const SETTINGS_KEY = "settings";

/** Minutes without use before the model is unloaded, until the user picks another time. */
export const DEFAULT_IDLE_MINUTES = 10;

/** The primary subtag of a language tag: "en-GB" gives "en". */
export const primaryLanguage = (tag: string) => tag.split(/[-_]/)[0]?.toLowerCase() ?? tag;

function defaultSettings(): Settings {
  return {
    targetLanguage: primaryLanguage(chrome.i18n.getUILanguage()),
    model: DEFAULT_FAMILY,
    idleMinutes: DEFAULT_IDLE_MINUTES,
    excludedSites: [],
  };
}

export async function getSettings(): Promise<Settings> {
  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as Partial<Settings> | undefined;
  const settings = { ...defaultSettings(), ...stored };
  // A model dropped from the list falls back to the default.
  if (!findFamily(settings.model)) settings.model = DEFAULT_FAMILY;
  return settings;
}

const inTurn = oneAtATime();

/** Changes this page asked for that aren't written yet, so writeNow can carry them. */
let unwritten: Partial<Settings> = {};

/**
 * Saves a change to some settings and returns them all. Updates from one
 * page run one after another, so two made at once can't each write back a
 * copy that lacks the other's change.
 */
export function updateSettings(change: Partial<Settings>): Promise<Settings> {
  unwritten = { ...unwritten, ...change };
  const update = async () => {
    const settings = { ...(await getSettings()), ...change };
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    // Done, unless a later change to the same setting is still waiting.
    for (const key of Object.keys(change) as (keyof Settings)[])
      if (unwritten[key] === change[key]) delete unwritten[key];
    return settings;
  };
  return inTurn(update);
}

/**
 * Writes a change at once, for a page that may be closing: there is no time
 * to read the settings first, as updateSettings does, so the change goes
 * over `known`, all the settings as the page last saw them, with this
 * page's changes still waiting to be written. If the page lives on, the
 * change is saved in turn too, so an update that read the settings before
 * this write can't undo it.
 */
export function writeNow(known: Settings, change: Partial<Settings>): Promise<void> {
  // Queued first, so the change is among those still waiting.
  void updateSettings(change).catch(() => {});
  return chrome.storage.local.set({ [SETTINGS_KEY]: { ...known, ...unwritten } });
}

/**
 * The sites in a list typed one per line, as hostnames: a pasted address,
 * with or without its scheme, gives its hostname, and repeats are dropped.
 */
export function parseSites(text: string): string[] {
  const sites = text
    .split("\n")
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean)
    .map((line) => URL.parse(line.includes("://") ? line : `https://${line}`)?.hostname || line);
  return [...new Set(sites)];
}

/**
 * Whether `hostname` is one of the excluded sites or a subdomain of one. A
 * site written as "*.example.com" or ".example.com" means the same as
 * "example.com".
 */
export function isExcluded(hostname: string, excludedSites: string[]): boolean {
  const host = hostname.toLowerCase();
  return excludedSites.some((site) => {
    const s = site
      .trim()
      .toLowerCase()
      .replace(/^\*?\./, "");
    return s !== "" && (host === s || host.endsWith(`.${s}`));
  });
}
