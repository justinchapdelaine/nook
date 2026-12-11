// The language of text on the page: the browser's detection on the text
// first (see core/tasks/language.ts), and the nearest lang attribute only
// when detection isn't reliable.
import { chooseLanguage, detect, sameLanguage } from "../../core/tasks/language";

export interface PageLanguage {
  /** The language detection on the text alone is sure of, else undefined. */
  reliable?: string;
  /** The best guess, falling back to the nearest lang attribute; undefined when there is none. */
  guess?: string;
}

/** Detects `text`'s language once, with the lang attribute nearest `near` as the fallback for the guess. */
export async function detectLanguage(text: string, near: Element | null): Promise<PageLanguage> {
  const detection = await detect(text);
  const lang = near?.closest("[lang]")?.getAttribute("lang") ?? document.documentElement.getAttribute("lang");
  return { reliable: chooseLanguage(detection, undefined), guess: chooseLanguage(detection, lang ?? undefined) };
}

/**
 * What text in `language` needs to be translated into `to`: whether it is
 * already in it, and the language to name as the source. Only the text
 * itself says it needs no translating: many sites set lang="en" whatever
 * they say. Nor is a guess naming the target taken as the source: "from
 * English to English" would hand the text back.
 */
export function sourceFor({ reliable, guess }: PageLanguage, to: string): { already: boolean; from?: string } {
  return {
    already: reliable !== undefined && sameLanguage(reliable, to),
    from: guess && !sameLanguage(guess, to) ? guess : undefined,
  };
}
