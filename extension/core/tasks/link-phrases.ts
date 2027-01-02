// Neighbouring links that read as one phrase ("physicien" "allemand"): they
// are sent to the model as one link, so their words can change places, and
// get their own words again in the translation. wordsToPlace and placeWords,
// which the page calls, do that and put lost tags back (see keep-tags.ts) in
// one go. Pure functions, so they run in Node.
import { findWords, placeTags, tagWords } from "./keep-tags";
import type { TagNode, TagTree } from "./tags";
import { APART, allTags, hasTags, parseTags, plainOf, subtags, wrap } from "./tags";
import { edges, hasLetters } from "./text";

/**
 * Whether two neighbouring links read as one phrase, so the second may
 * belong before the first in another language ("physicien" "allemand"): a
 * space and nothing else comes between them, both have letters, and the second starts with a small letter, where a name, a
 * title or another item of a list would have a capital. Scripts without
 * capitals can't tell the two apart, so their links are never joined.
 */
const onePhrase = (a: TagNode, between: string, b: TagNode) => {
  const [first, second] = [plainOf(a).trim(), plainOf(b).trim()];
  return (
    a.kind === "a" &&
    b.kind === "a" &&
    subtags(a).length + subtags(b).length === 0 &&
    hasLetters(first) &&
    /^\p{Ll}/u.test(second) &&
    /^\s+$/.test(between) &&
    !between.includes(APART)
  );
};

/** Longest run of links taken for a phrase: more in a row are a list, such as a page's topics. */
const MAX_PHRASE = 3;

/** A parsed text's words outside its links. */
const outsideLinks = (node: TagTree | TagNode): string =>
  node.children.map((c) => (typeof c === "string" ? c : c.kind === "a" ? "" : outsideLinks(c))).join("");

/**
 * The links in a text that read as one phrase with the next (see onePhrase),
 * as lists of two or more. A text of links alone has none: it is a menu. Nor
 * do links right after a colon, which are a list with its label.
 */
const phrasesOf = (tree: TagTree) => (hasLetters(outsideLinks(tree)) ? phrasesIn(tree) : []);

function phrasesIn(node: TagTree | TagNode): TagNode[][] {
  const runs: TagNode[][] = [];
  let between = "";
  let listed = false;
  for (const child of node.children) {
    if (typeof child === "string") {
      between += child;
      continue;
    }
    const run = runs.at(-1);
    const last = run?.at(-1);
    // The label may be in a tag of its own, such as bold.
    const label = between.trim() || !last ? between : plainOf(last);
    if (/[:：]\s*$/u.test(label)) listed = true;
    else if (between.trim()) listed = false;
    if (!listed && run && last && onePhrase(last, between, child)) run.push(child);
    else runs.push([child]);
    between = "";
  }
  return [...runs.filter((r) => r.length > 1 && r.length <= MAX_PHRASE), ...subtags(node).flatMap(phrasesIn)];
}

/**
 * Rewrites the part of `text` that each phrase of `source` takes up: its
 * links, and what is between them. A part `rewrite` returns nothing for stays.
 */
function mapPhrases(
  source: string,
  text: string,
  rewrite: (phrase: TagNode[], part: TagTree) => string | undefined,
): string {
  const [from, tree] = [parseTags(source), parseTags(text)];
  if ("problem" in from || "problem" in tree) return text;
  const phraseOf = new Map(phrasesOf(from).flatMap((phrase) => phrase.map((n) => [n.id, phrase] as const)));
  if (phraseOf.size === 0) return text;
  const phraseAt = (child: string | TagNode) => (typeof child === "string" ? undefined : phraseOf.get(child.id));
  const write = (children: readonly (string | TagNode)[]): string =>
    children.map((c) => (typeof c === "string" ? c : wrap(c, map(c.children)))).join("");
  const map = (children: readonly (string | TagNode)[]): string => {
    let out = "";
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as string | TagNode;
      const phrase = phraseAt(child);
      const end = phrase ? children.findLastIndex((c) => phraseAt(c) === phrase) : i;
      const part = children.slice(i, end + 1);
      out += (phrase && rewrite(phrase, { children: part })) ?? write(part);
      i = end;
    }
    return out;
  };
  return map(tree.children);
}

/**
 * A text with each run of links that reads as one phrase (see onePhrase)
 * under its first link's tag, as it is sent. A model keeps tags in the order
 * they came, and so the words in them: "<a1>physicien</a1>
 * <a2>allemand</a2>" came back as "physicist German" however the prompt put
 * it. splitLinks gives each link its words again.
 */
export const joinLinks = (source: string) =>
  mapPhrases(source, source, ([first], part) => wrap(first as TagNode, plainOf(part)));

/**
 * Whether words left over next to a link's neighbour can stand for the
 * link's own: an article or a preposition ("The" for "savant") is too short.
 */
const standsFor = (node: TagNode, left: string) => left.trim().length > plainOf(node).trim().length / 2;

/**
 * Gives the links joinLinks joined their own words again, in the
 * translation of a text sent that way, or in what this made of it before.
 * Each link's words are looked for as findWords does; a link whose words
 * aren't found gets those left over where it belongs (see standsFor). When
 * that doesn't give every link words, as when the translation turned them
 * round (the page's links never move), the last link gets the whole phrase
 * and the others are left empty: the page's spaces between them then come
 * before the words, where they don't show, and not before a comma after them.
 */
export const splitLinks = (
  source: string,
  translation: string,
  alone: ReadonlyMap<string, string> = new Map(),
): string =>
  mapPhrases(source, translation, (phrase, part) => {
    // Only a phrase still whole, in the one tag that was sent or in the last link: placeTags may have placed some links.
    const whole = part.children.at(-1) as TagNode;
    if (plainOf({ children: part.children.slice(0, -1) }).trim()) return undefined;
    const text = plainOf(whole).trim();
    if (!text) return undefined;
    // A space inside the link, at the end of the phrase, goes after it.
    const [before, after] = edges(plainOf(whole));
    /** Where the words of each link so far start. */
    const starts: number[] = [];
    let cursor = 0;
    phrase.forEach((node, i) => {
      const found = findWords(text, plainOf(node).trim(), alone, cursor);
      if (!found) return;
      const previous = phrase[i - 1];
      if (previous && starts.length === i - 1 && standsFor(previous, text.slice(cursor, found[0]))) starts.push(cursor);
      if (starts.length !== i) return;
      starts.push(i === 0 ? 0 : found[0]);
      cursor = found[1];
    });
    const last = phrase.at(-1) as TagNode;
    if (starts.length === phrase.length - 1 && standsFor(last, text.slice(cursor))) starts.push(cursor);
    // Not every link has words: with each starting at 0, the last gets the whole phrase and the others none.
    const at = starts.length < phrase.length ? phrase.map(() => 0) : starts;
    const placed = phrase
      .map((node, i) => {
        const words = text.slice(at[i], at[i + 1]);
        // Whitespace at their edges goes between the links.
        const [lead, trail] = edges(words);
        return `${lead}${wrap(node, words.trim())}${trail}`;
      })
      .join("");
    return `${before}${placed}${after}`;
  });

/**
 * The words to look for to give more of a translation's tags their place (see
 * placeWords), most of them translated on their own first (see needsAsking): every tag's when it lost them all, and those
 * of joined links not told apart yet, whose words are all in the last one.
 */
export function wordsToPlace(source: string, translation: string): string[] {
  if (!hasTags(translation)) return tagWords(source);
  const [from, got] = [parseTags(source), parseTags(translation)];
  if ("problem" in from || "problem" in got) return [];
  const filled = new Set(allTags(got).flatMap((n) => (plainOf(n).trim() ? [n.id] : [])));
  return phrasesOf(from)
    .filter((phrase) => phrase.every((n) => filled.has(n.id) === (n === phrase.at(-1))))
    .flatMap((phrase) => phrase.map((n) => plainOf(n).trim()));
}

/**
 * Whether a tag's words need translating on their own to be found in the
 * translation: not a number, or another text with no letters, that stands
 * there as it is, such as a footnote's "18" or "[18]", as it is looked for that
 * way too (see findWords). The "2" in "1200" doesn't count.
 */
export const needsAsking = (words: string, translation: string): boolean =>
  hasLetters(words) || !new RegExp(`(?<!\\p{Nd})${RegExp.escape(words)}(?!\\p{Nd})`, "u").test(translation);

/** A translation with the tags wordsToPlace asked words for put in place, or undefined when that changes nothing. */
export function placeWords(
  source: string,
  translation: string,
  alone: ReadonlyMap<string, string>,
): string | undefined {
  if (!hasTags(translation)) return placeTags(source, translation, alone);
  const placed = splitLinks(source, translation, alone);
  return placed === translation ? undefined : placed;
}
