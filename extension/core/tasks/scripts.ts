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

/**
 * Writing systems that borrow Chinese characters but always mix in their
 * own: Japanese prose has kana, Korean has Hangul. A reply in those that
 * is a run of Chinese characters with none of its own script is Chinese.
 */
const OWN: Record<string, RegExp> = {
  Jpan: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  Kore: /\p{Script=Hangul}/u,
};
/** Chinese characters enough to be running prose, not a name, heading or compound term (which Japanese can write in kanji alone). */
const MIN_HAN = 20;
/** A list of names in kanji: items set apart by the list comma 、, a middle dot or line breaks, with no sentence punctuation. */
const LIST = /[、・\n]/u;
const SENTENCE = /[。，！？；,.!?;]/u;

const CHECKED = [...new Set(Object.values(SCRIPTS).flat())];
const PATTERNS = new Map(CHECKED.map((script) => [script, new RegExp(`\\p{Script=${script}}`, "u")]));

const scriptsIn = (text: string) => CHECKED.filter((script) => PATTERNS.get(script)?.test(text));

/**
 * Whether `reply`, meant to be `source` translated to `to`, has letters
 * from a script that neither the target language, the source nor Latin
 * uses, or that is Chinese where Japanese or Korean was asked for. A
 * target whose script isn't known here is never flagged.
 */
export function inWrongScript(reply: string, source: string, to: string): boolean {
  let target: string | undefined;
  try {
    target = new Intl.Locale(to).maximize().script;
  } catch {
    return false;
  }
  const expected = target ? SCRIPTS[target] : undefined;
  if (!target || !expected) return false;
  const allowed = new Set(["Latin", ...expected, ...scriptsIn(source)]);
  if (scriptsIn(reply).some((script) => !allowed.has(script))) return true;
  const own = OWN[target];
  return (
    own !== undefined &&
    !own.test(reply) &&
    !(LIST.test(reply) && !SENTENCE.test(reply)) &&
    (reply.match(/\p{Script=Han}/gu)?.length ?? 0) >= MIN_HAN
  );
}
