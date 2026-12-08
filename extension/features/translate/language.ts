// Works out which language a piece of text is in. Many sites mark every page
// lang="en" whatever it says, so the text itself comes first, through
// chrome.i18n.detectLanguage (chrome.tabs.detectLanguage never answers in
// Helium). The nearest lang attribute is the fallback when detection isn't
// reliable; otherwise the language is unknown.
import { primaryLanguage } from "../../core/settings";

/** Enough text for a reliable guess; detection gets slower, not better, past this. */
export const SAMPLE_CHARS = 2000;

export interface Detection {
  isReliable: boolean;
  languages: { language: string; percentage: number }[];
}

/** The text's language as a primary subtag ("fr"), or undefined when unknown. */
export function chooseLanguage(
  detection: Detection | undefined,
  langAttribute: string | undefined,
): string | undefined {
  const top = detection?.languages[0]?.language;
  if (detection?.isReliable && top && top !== "und") return primaryLanguage(top);
  const attribute = langAttribute?.trim();
  if (!attribute) return undefined;
  // Pages put anything in lang, such as "en US" or an unfilled "{{ locale }}"; only a real tag counts.
  try {
    const [tag] = Intl.getCanonicalLocales(attribute);
    return tag ? primaryLanguage(tag) : undefined;
  } catch {
    return undefined;
  }
}

async function detect(text: string): Promise<Detection | undefined> {
  try {
    return await chrome.i18n.detectLanguage(text.slice(0, SAMPLE_CHARS));
  } catch (error) {
    console.warn("Nook: language detection failed", error);
    return undefined;
  }
}

/** The text's language when detection on the text alone is reliable, else undefined. Short text often isn't. */
export const detectReliably = async (text: string) => chooseLanguage(await detect(text), undefined);

export async function detectLanguage(text: string, near: Element | null): Promise<string | undefined> {
  const detection = await detect(text);
  const lang = near?.closest("[lang]")?.getAttribute("lang") ?? document.documentElement.getAttribute("lang");
  return chooseLanguage(detection, lang ?? undefined);
}

/**
 * Whether two languages count as the same for translation. Detection calls
 * Tagalog "fil"; Nook offers it as "fil" too, but a page may say "tl".
 */
export function sameLanguage(a: string, b: string): boolean {
  const norm = (code: string) => (code === "tl" ? "fil" : code);
  return norm(a) === norm(b);
}

/** A text's words, as written. */
const wordsOf = (text: string) => text.match(/\p{L}+/gu) ?? [];

/**
 * Whether `translation` was translated at all. A small model sometimes hands
 * text back as it was, or with a word or two changed: most of its words are
 * the source's, written the same way, and it is still reliably in the
 * source language. Names, which stay the same in every language, aren't
 * reliably in any language, so they pass.
 */
export async function translated(translation: string, text: string, from: string, to: string): Promise<boolean> {
  const words = wordsOf(translation);
  const source = new Set(wordsOf(text));
  if (words.filter((w) => source.has(w)).length <= words.length / 2) return true;
  const lang = await detectReliably(translation);
  return !lang || !sameLanguage(lang, from) || sameLanguage(lang, to);
}
