// The language of text on the page: the browser's detection on the text
// first (see core/tasks/language.ts), and the nearest lang attribute only
// when detection isn't reliable.
import { chooseLanguage, detect } from "../../core/tasks/language";

export interface PageLanguage {
  /** The language detection on the text alone is sure of, else undefined. Only this may say text needs no translating. */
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
