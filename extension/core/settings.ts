// Typed settings, kept in chrome.storage.local with one key per setting.
// Readers get the defaults for anything not set yet.
import { DEFAULT_FAMILY, findFamily } from "./models";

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

/** Where all the settings were kept together before each had its own key; still read, never written. */
const OLD_SETTINGS_KEY = "settings";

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
  const defaults = defaultSettings();
  const stored = await chrome.storage.local.get([...Object.keys(defaults), OLD_SETTINGS_KEY]);
  const { [OLD_SETTINGS_KEY]: old, ...own } = stored as Partial<Settings> & { [OLD_SETTINGS_KEY]?: Partial<Settings> };
  const settings = { ...defaults, ...old, ...own };
  // A model dropped from the list falls back to the default.
  if (!findFamily(settings.model)) settings.model = DEFAULT_FAMILY;
  return settings;
}

/**
 * Saves a change to some settings. Each setting has its own key, so a write
 * needs no read first: changes made at once, from any page, can't undo each
 * other, and a page that is closing can still save in its last moment.
 */
export async function updateSettings(change: Partial<Settings>): Promise<void> {
  await chrome.storage.local.set(change);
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
