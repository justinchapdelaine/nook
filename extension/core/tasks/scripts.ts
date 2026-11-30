// Catches a translation written in the wrong language. Small models drift
// into a language they saw a lot in training (Qwen into Chinese) whatever
// the prompt says. The check is on writing systems, so it needs no model and
// works the same for every model: a reply may use the target language's
// script, the scripts already in the source (names, quotes) and Latin
// (brands, code, URLs); a letter from any other script means the reply went
// astray.

/** The Unicode scripts each writing system (ISO 15924, from Intl.Locale) uses. */
const SCRIPTS: Record<string, readonly string[]> = {
  Latn: ["Latin"],
  Cyrl: ["Cyrillic"],
  Grek: ["Greek"],
  Arab: ["Arabic"],
  Hebr: ["Hebrew"],
  Deva: ["Devanagari"],
  Thai: ["Thai"],
  Hans: ["Han"],
  Hant: ["Han"],
  Jpan: ["Han", "Hiragana", "Katakana"],
  Kore: ["Hangul", "Han"],
};

const CHECKED = [...new Set(Object.values(SCRIPTS).flat())];
const PATTERNS = new Map(CHECKED.map((script) => [script, new RegExp(`\\p{Script=${script}}`, "u")]));

const scriptsIn = (text: string) => CHECKED.filter((script) => PATTERNS.get(script)?.test(text));

/**
 * Whether `reply`, meant to be `source` translated to `to`, has letters
 * from a script that neither the target language, the source nor Latin
 * uses. A target whose script isn't known here is never flagged.
 */
export function inWrongScript(reply: string, source: string, to: string): boolean {
  let target: string | undefined;
  try {
    target = new Intl.Locale(to).maximize().script;
  } catch {
    return false;
  }
  const expected = target ? SCRIPTS[target] : undefined;
  if (!expected) return false;
  const allowed = new Set(["Latin", ...expected, ...scriptsIn(source)]);
  return scriptsIn(reply).some((script) => !allowed.has(script));
}
