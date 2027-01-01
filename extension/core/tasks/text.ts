// Small questions about text that several tasks ask: whether it has words, how
// its writing system sets words apart, and where a space belongs. Pure
// functions, so they run in Node.

export const hasLetters = (text: string) => /\p{L}/u.test(text);

/** Chinese and Japanese writing, which has no spaces between words or sentences. */
export const CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\u3000-\u303f\uff00-\uffef]/u;

/** Writing without spaces between words. Thai has them between sentences. */
export const SPACELESS = new RegExp(`${CJK.source}|\\p{scx=Thai}`, "u");

/**
 * A web address written out in text. It can have accents
 * ("https://bücher.de"), but ends where writing without spaces goes on after
 * it, or where Korean adds an ending to it ("https://example.com에서").
 */
const ADDRESS = new RegExp(`https?://(?:(?!${SPACELESS.source}|(?<=[a-z0-9])\\p{scx=Hangul})\\S)+`, "giu");

/** Whether text has anything to translate: letters, outside any web address written out in it. */
export const hasWords = (text: string) => hasLetters(text.replace(ADDRESS, ""));

/** The whitespace a text starts and ends with, kept so the translation sits next to its neighbours as the original did. */
export const edges = (text: string) => [text.match(/^\s*/)?.[0] ?? "", text.match(/\s*$/)?.[0] ?? ""] as const;

/** Chinese and Japanese characters, written without spaces between words. */
const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u;

/** Whether two neighbouring characters belong to one word: letters or digits both, outside Chinese and Japanese. */
export const sameWord = (a = "", b = "") => /^[\p{L}\p{N}]{2}$/u.test(a + b) && !UNSPACED.test(a + b);

/**
 * Whether a space usually stands between two characters: after a word or
 * the punctuation that ends one, and before a word or an opening bracket.
 * Quotes don't count, since many both open and close. A word can end in a
 * vowel sign or accent of its own (\p{M}), as in Hindi.
 */
export const spaceBetween = (a = "", b = "") =>
  /[\p{L}\p{M}\p{N}.,;:!?…)\]}%]/u.test(a) && /[\p{L}\p{N}([{¿¡]/u.test(b) && !UNSPACED.test(a + b);
