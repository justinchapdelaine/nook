// Which language a text is in, and whether a translation left it in the
// source language. Detection is chrome.i18n.detectLanguage
// (chrome.tabs.detectLanguage never answers in Helium). Many sites mark
// every page lang="en" whatever it says, so the text itself comes first; a
// lang attribute is only a fallback, chosen by the caller.
import { primaryLanguage } from "../languages";

const englishNames = new Intl.DisplayNames(["en"], { type: "language" });
/** A language's English name, as prompts give it: "fr" gives "French". */
export const languageName = (code: string) => englishNames.of(code) ?? code;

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

/** The browser's detection of the text's language, or undefined when it failed. */
export async function detect(text: string): Promise<Detection | undefined> {
  try {
    return await chrome.i18n.detectLanguage(text.slice(0, SAMPLE_CHARS));
  } catch (error) {
    console.warn("Nook: language detection failed", error);
    return undefined;
  }
}

/** The text's language when detection on the text alone is reliable, else undefined. Short text often isn't. */
export const detectReliably = async (text: string) => chooseLanguage(await detect(text), undefined);

/**
 * Whether two languages count as the same for translation. Detection calls
 * Tagalog "fil"; Nook offers it as "fil" too, but a page may say "tl".
 */
export function sameLanguage(a: string, b: string): boolean {
  const norm = (code: string) => (code === "tl" ? "fil" : code);
  return norm(a) === norm(b);
}

/**
 * Whether `text` reads as `to`, or can't reliably be told: a summary that a
 * small model wrote in its source's language, not the user's, fails.
 */
export async function inLanguage(
  text: string,
  to: string,
  detectIn: (text: string) => Promise<string | undefined> = detectReliably,
): Promise<boolean> {
  const lang = await detectIn(text);
  return !lang || sameLanguage(lang, to);
}

/** A text's words, as written. */
const wordsOf = (text: string) => text.match(/\p{L}+/gu) ?? [];

/**
 * Least share of names and numbers in a reference. The good translations of
 * references it was measured on had 43% or more; few sentences do
 * (docs/bench-results.md, "References").
 */
const REFERENCE_SHARE = 0.4;
/** A year from 1000 to 2099. Prices, opening hours and amounts rarely look like one. */
const YEAR = /(?<!\p{N})(1\d|20)\d\d(?!\p{N})/u;

/**
 * Whether a text reads as references to books or articles: it has a year,
 * and much of each line is numbers and names (a capital, then a small
 * letter), so a sentence among them doesn't pass with them. Single letters,
 * such as initials and the "p." of a page, don't count. A caption full of
 * names and dates can read as one too. Text with letters that have no
 * capitals (Japanese, Hindi, Arabic) never does, since names can't be told
 * there.
 */
function likeReference(text: string): boolean {
  // The ª and º of "nº 2" have no capitals either.
  if (!YEAR.test(text) || /[\p{Lo}--[ªº]]/v.test(text)) return false;
  return text.split("\n").every((line) => {
    const parts = line.match(/\p{L}{2,}|\p{N}+/gu) ?? [];
    const fixed = parts.filter((part) => /^(\p{Lu}\p{Ll}|\p{N})/u.test(part));
    return fixed.length >= parts.length * REFERENCE_SHARE;
  });
}

/**
 * Whether `translation` was translated at all. A small model sometimes hands
 * text back as it was, or with a word or two changed: most of its words are
 * the source's, written the same way, and it is still reliably in the
 * source language. Names, which stay the same in every language, aren't
 * reliably in any language, so they pass. So do references, which keep their
 * titles and names when they are translated well (see likeReference).
 * `detectIn` is the detector, the browser's unless a test or Nook Bench
 * passes its own.
 */
export async function translated(
  translation: string,
  text: string,
  from: string,
  to: string,
  detectIn: (text: string) => Promise<string | undefined> = detectReliably,
): Promise<boolean> {
  const words = wordsOf(translation);
  const source = new Set(wordsOf(text));
  if (words.filter((w) => source.has(w)).length <= words.length / 2) return true;
  if (likeReference(translation)) return true;
  const lang = await detectIn(translation);
  return !lang || !sameLanguage(lang, from) || sameLanguage(lang, to);
}
