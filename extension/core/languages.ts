// The languages Nook offers to translate into, as primary language subtags
// (Tagalog is "fil", as chrome.i18n.detectLanguage reports it). Names are
// shown in the browser's language through Intl.DisplayNames.
export const TARGET_LANGUAGES = [
  "en",
  "fr",
  "de",
  "es",
  "it",
  "pt",
  "nl",
  "pl",
  "uk",
  "ru",
  "tr",
  "vi",
  "fil",
  "ja",
  "zh",
  "ko",
] as const;

/** The primary subtag of a language tag: "en-GB" gives "en". */
export const primaryLanguage = (tag: string) => tag.split(/[-_]/)[0]?.toLowerCase() ?? tag;

/** Built when first used: the service worker reads this file through the settings, and shows no names. */
let names: Intl.DisplayNames | undefined;

/** The language to translate into until the user picks one: the browser's, when Nook offers it, and otherwise English. */
export function defaultLanguage(browserLanguage: string): string {
  return TARGET_LANGUAGES.find((code) => code === primaryLanguage(browserLanguage)) ?? "en";
}

/** A language's name in the browser's language, or its code when the browser has no name for it. */
export function languageLabel(code: string): string {
  names ??= new Intl.DisplayNames([navigator.language], { type: "language" });
  return names.of(code) ?? code;
}
