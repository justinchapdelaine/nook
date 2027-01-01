// Inline formatting in text sent for translation: a link or other formatting
// is marked with numbered tags, <a1>…</a1> for a link and <b2>…</b2> for
// anything else, and the model is asked to keep them around the words they
// surround. This module owns the format: it checks that a translation kept
// a text's tags as they were, puts back tags a reply dropped where it can,
// strips them where it can't, and tells when a reply may have dropped words
// along with a tag, so the text goes again without tags. Pure functions, so they run in Node.
// Nothing here is ever parsed as HTML: the tags are read with a pattern, and
// the text between them only ever goes into text nodes.

import { flatten } from "./budget";

/** One tag: <a1>, </a1>, <b2>… Only these two letters, numbered from 1. */
export const TAG = /<(\/?)([ab])([1-9]\d*)>/g;

export type TagKind = "a" | "b";

export const tag = (kind: TagKind, id: number, close = false) => `<${close ? "/" : ""}${kind}${id}>`;

/** `text` between a tag's two ends. */
export const wrap = ({ kind, id }: { kind: TagKind; id: number }, text: string) =>
  `${tag(kind, id)}${text}${tag(kind, id, true)}`;

/**
 * A space in a tagged text between links that don't sit next to each other in
 * the page, such as those on either side of a picture, which are never one
 * phrase (see onePhrase). It is whitespace, sent as a plain space (see settleBlock), and
 * not "\n", where Intl.Segmenter would end a sentence.
 */
export const APART = "\v";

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

export const hasTags = (text: string) => text.search(TAG) >= 0;

/** How many tags are open at the end of `text`: 0 when it holds only whole tags. */
export function openTags(text: string): number {
  let depth = 0;
  for (const [, slash] of text.matchAll(TAG)) depth += slash ? -1 : 1;
  return depth;
}

/**
 * A tag as a model may rewrite it: another case, or spaces inside
 * ("<A1>", "< /b2 >"). Turned back into Nook's own spelling before a reply
 * is checked, and taken out with the rest when it is stripped.
 */
const LOOSE_TAG = /<\s*(\/?)\s*([ab])\s*([1-9]\d*)\s*>/gi;

/** A tag as the model writes it back (see toWire), in any case and spacing, with or without quotes around the id. */
const WIRE_TAG = /<\s*([ab])\s+id\s*=\s*["']?([1-9]\d*)["']?\s*>|<\s*\/\s*([ab])\s*>/gi;

/**
 * Whether text has anything a reply's tags could be read as, in Nook's
 * spelling or as the model sees them (see toWire): such page text is never
 * sent with tags. Other HTML written out as text ("<a href=…>", "<b>") can't
 * be, so it doesn't count.
 */
export const looksLikeTags = (text: string) => text.search(LOOSE_TAG) >= 0 || text.search(WIRE_TAG) >= 0;

/** The text with every tag taken out, however the model spelled it. */
export const stripTags = (text: string) => text.replace(LOOSE_TAG, "");

/** A reply with its tags spelled as Nook sent them. */
export const tidyTags = (text: string) =>
  text.replace(
    LOOSE_TAG,
    (_, slash: string, kind: string, digits: string) => `<${slash}${kind.toLowerCase()}${digits}>`,
  );

/**
 * Tags as the model sees and writes them: real HTML names, <a id=1>…</a>
 * for a link and <b id=2>…</b> for other formatting, with the number on the
 * opening tag only, as in HTML. Models have read far more HTML than Nook's
 * own <a1> tags: with a worked example in the prompt, Qwen3.5 4B kept every
 * tag in 75 of 120 sentences against 52, and 2B in as many as before (Nook
 * Bench E9). Only the request and the reply are written this way; the rest
 * of Nook works with its own tags. The id has no quotes, as in the prompt's
 * example and in what E9 measured.
 */
export const toWire = (text: string) =>
  wireable(text)
    ? text.replace(TAG, (_, slash: string, kind: string, id: string) => (slash ? `</${kind}>` : `<${kind} id=${id}>`))
    : text;

/** Whether a text's tags are Nook's own, whole and well nested; page text that only looks like tags (rare: a page about markup) goes as written. */
export const wireable = (text: string) => !("problem" in parseTags(text));

/**
 * A reply written with toWire's tags, in Nook's own: a closing tag closes
 * the latest open tag of its name, as in HTML. A closing tag with nothing to
 * close stays as written, so its brackets send the text again without tags
 * (see strayBrackets). Tags already in Nook's spelling pass through.
 */
export function fromWire(reply: string): string {
  const open: { kind: TagKind; id: number }[] = [];
  return reply.replace(WIRE_TAG, (whole, openKind?: string, id?: string, closeKind?: string) => {
    if (openKind && id) {
      const kind = openKind.toLowerCase() as TagKind;
      open.push({ kind, id: Number(id) });
      return tag(kind, Number(id));
    }
    const kind = (closeKind as string).toLowerCase() as TagKind;
    const at = open.findLastIndex((each) => each.kind === kind);
    if (at < 0) return whole;
    // at >= 0, so splice takes one.
    const [closed] = open.splice(at, 1) as [(typeof open)[number]];
    return tag(kind, closed.id, true);
  });
}

/**
 * How to read a reply's tags for `source`: back into Nook's own spelling
 * (fromWire), also for text sent without tags, so keepTags strips any the
 * reply added. Only page text that itself looks like tags, sent as it is,
 * keeps the reply as written; keepTags leaves that alone too.
 */
export const replyTagsFor = (source: string): ((reply: string) => string) =>
  wireable(source) && (hasTags(source) || !looksLikeTags(source)) ? fromWire : (reply) => reply;

/** A tag and what it surrounds, in a parsed text. */
export interface TagNode {
  id: number;
  kind: TagKind;
  /** Text and tags inside it, in order. */
  children: (string | TagNode)[];
}

/** A parsed text: the text and tags at its top level. */
export interface TagTree {
  children: (string | TagNode)[];
}

/** Parses a tagged text, or says what is wrong with its tags. */
export function parseTags(text: string): TagTree | { problem: string } {
  const root: TagTree = { children: [] };
  const stack: (TagTree | TagNode)[] = [root];
  const seen = new Set<number>();
  let cursor = 0;
  for (const match of text.matchAll(TAG)) {
    const [, slash, kind, digits] = match;
    const id = Number(digits);
    const current = stack.at(-1) as TagTree | TagNode;
    if (match.index > cursor) current.children.push(text.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    if (slash) {
      if (!("id" in current) || current.id !== id || current.kind !== kind) return { problem: "misnested" };
      stack.pop();
    } else {
      if (seen.has(id)) return { problem: "repeated" };
      seen.add(id);
      const node: TagNode = { id, kind: kind as TagKind, children: [] };
      current.children.push(node);
      stack.push(node);
    }
  }
  if (stack.length > 1) return { problem: "unclosed" };
  if (cursor < text.length) root.children.push(text.slice(cursor));
  return root;
}

const subtags = (node: TagTree | TagNode) => node.children.filter((c): c is TagNode => typeof c !== "string");

/** Every tag in a parsed text, outer ones first. */
export const allTags = (node: TagTree | TagNode): TagNode[] => subtags(node).flatMap((n) => [n, ...allTags(n)]);

/** A parsed text's words, without its tags. */
export const plainOf = (node: TagTree | TagNode): string =>
  node.children.map((c) => (typeof c === "string" ? c : plainOf(c))).join("");

export type TagCheck = { ok: true; tree: TagTree } | { ok: false; problem: string };

/**
 * Whether `translation` kept the tags of `source` as they were: the same
 * tags, each once, inside the same tag and in the same order as their
 * neighbours, and none left empty (unless `allowEmpty`, for placeTags's
 * result). The page's elements stay where they are
 * and only their text changes, so a reply that moved a tag elsewhere, or
 * swapped two, can't be put in the page as written.
 */
export function checkTags(source: string, translation: string, { allowEmpty = false } = {}): TagCheck {
  const expected = parseTags(source);
  // Text whose own words look like tags (rare: a page about markup) is sent as it is, and never checked.
  if ("problem" in expected) return { ok: false, problem: "source" };
  const tree = parseTags(translation);
  if ("problem" in tree) return { ok: false, problem: tree.problem };
  const want = new Map(allTags(expected).map((n) => [n.id, n]));
  const got = allTags(tree);
  if (got.some((n) => want.get(n.id)?.kind !== n.kind)) return { ok: false, problem: "unknown tag" };
  if (got.length < want.size) return { ok: false, problem: "missing tag" };
  const same = (a: TagTree | TagNode, b: TagTree | TagNode): boolean => {
    const [x, y] = [subtags(a), subtags(b)];
    return x.length === y.length && x.every((n, i) => n.id === y[i]?.id && same(n, y[i] as TagNode));
  };
  if (!same(expected, tree)) return { ok: false, problem: "moved" };
  // Text in a link with none left would leave an empty link, unless placeTags left it empty on purpose.
  if (!allowEmpty && got.some((n) => !plainOf(n).trim() && plainOf(want.get(n.id) as TagNode).trim())) {
    return { ok: false, problem: "empty tag" };
  }
  return { ok: true, tree };
}

/** Chinese and Japanese characters, written without spaces between words. */
const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u;

/** Whether two neighbouring characters belong to one word: letters or digits both, outside Chinese and Japanese. */
const sameWord = (a = "", b = "") => /^[\p{L}\p{N}]{2}$/u.test(a + b) && !UNSPACED.test(a + b);

/**
 * Whether a space usually stands between two characters: after a word or
 * the punctuation that ends one, and before a word or an opening bracket.
 * Quotes don't count, since many both open and close. A word can end in a
 * vowel sign or accent of its own (\p{M}), as in Hindi.
 */
export const spaceBetween = (a = "", b = "") =>
  /[\p{L}\p{M}\p{N}.,;:!?…)\]}%]/u.test(a) && /[\p{L}\p{N}([{¿¡]/u.test(b) && !UNSPACED.test(a + b);

/** What a footnote's number comes right after: a word, a number or closing punctuation, but not an opening bracket or quote, a sign or a dash. */
const AFTER_TEXT = /[^\s\p{Ps}\p{Pi}\p{S}\p{Pd}]$/u;

/** A whole number in a text, and what it stands right after: text, as in "Nippur18", a number, as in "3,18", or neither, as in "18 cities". */
interface NumberIn {
  index: number;
  digits: string;
  after: "text" | "number" | "nothing";
}

const numbersIn = (text: string): NumberIn[] =>
  [...text.matchAll(/\p{Nd}+/gu)].map(({ index, 0: digits }) => {
    const before = text.slice(0, index);
    return {
      index,
      digits,
      after: /\p{Nd}[.,]$/u.test(before) ? "number" : AFTER_TEXT.test(before) ? "text" : "nothing",
    };
  });

/** A tag around a number alone, and the closing tags right before it. */
const NUMBER_TAG = /((?:<\/[ab]\d+>)*)<([ab])([1-9]\d*)>(\p{Nd}+)(?=\s*<\/)/gu;

/** Where the numbers that stand right against the text before them went in a reply, as a footnote's does. */
interface Notes {
  /** By tag id, each one's place, or undefined for one that can't be told from the other numbers: it has no place. */
  places: Map<number, number | undefined>;
  /** By tag id, where the note right after a tag went: the tag's words may end there. */
  next: Map<number, number>;
}

/**
 * Finds the notes of `source` in `reply`, a reply without its tags. Nothing
 * sets a note's number apart there ("Nippur18"), so it is known only from
 * how it stood in the source: the reply must have that number right against
 * text as many times, and only as notes of one kind, whose order then
 * doesn't matter (not "km2"). Digits that touch are one number, such as the
 * year and the note in "200918", or two notes in a row. A note not found that
 * way is left to be looked for as other words are, if it can't be mixed up
 * with another number.
 */
function findNotes(source: string, reply: string): Notes {
  const [inSource, inReply] = [numbersIn(stripTags(source)), numbersIn(reply)];
  const notes = [...source.matchAll(NUMBER_TAG)].flatMap(
    ({ index, 1: closing = "", 2: kind, 3: id, 4: number = "" }) => {
      const before = stripTags(source.slice(0, index));
      if (!AFTER_TEXT.test(before)) return [];
      // The whole number the note is in, which starts earlier when the text before ends in digits.
      const own = inSource.findLast((each) => each.index <= before.length) as NumberIn;
      return [{ id: Number(id), kind, number, closing, own, offset: before.length - own.index }];
    },
  );
  const found: Notes = { places: new Map(), next: new Map() };
  for (const { id, kind, number, closing, own, offset } of notes) {
    // A note after a year and a full stop, or after another note and a comma, may follow a word in the reply.
    const alike = ({ digits, after }: NumberIn) =>
      digits === own.digits && (after === own.after || (own.after === "number" && after === "text"));
    const [was, now] = [inSource.filter(alike), inReply.filter(alike)];
    const match = now[was.indexOf(own)];
    const areNotes = was.every((each) => notes.some((note) => note.own === each && note.kind === kind));
    // One more that stands apart may be the note, and the one against text new ("5 m2" for "5 mètres carrés").
    const apart = (numbers: NumberIn[]) =>
      numbers.filter((n) => n.digits === own.digits && n.after === "nothing").length;
    if (match && was.length === now.length && areNotes && apart(inReply) <= apart(inSource)) {
      const place = match.index + offset;
      found.places.set(id, place);
      for (const [, , , before] of closing.matchAll(TAG)) found.next.set(Number(before), place);
    } else if (match || inSource.some((each) => each !== own && each.digits === number)) {
      found.places.set(id, undefined);
    }
  }
  return found;
}

/** Where a place in a text without its tags is in the text with them. */
function placeWithTags(text: string, place: number | undefined): number | undefined {
  if (place === undefined) return undefined;
  let at = place;
  for (const { index, 0: tag } of text.matchAll(TAG)) if (index <= at) at += tag.length;
  return at;
}

/** Where `needle` stands in `text` right before a note's place (see Notes), when there is a note and it does. */
function placeBefore(text: string, needle: string, note: number | undefined): number | undefined {
  if (note === undefined || !text.endsWith(needle, note)) return undefined;
  const at = note - needle.length;
  return sameWord(text[at - 1], needle[0]) ? undefined : at;
}

/**
 * Where `needle` occurs in `text` as whole words, outside any tag, if it
 * occurs exactly once.
 */
function onlyPlace(text: string, needle: string): number | undefined {
  const tagSpans = [...text.matchAll(TAG)].map((m) => [m.index, m.index + m[0].length] as const);
  const places: number[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    if (tagSpans.some(([start, stop]) => at < stop && end > start)) continue;
    if (sameWord(text[at - 1], needle[0]) || sameWord(needle.at(-1), text[end])) continue;
    places.push(at);
  }
  return places.length === 1 ? places[0] : undefined;
}

/**
 * Puts back tags a reply left out, where the words they surrounded came
 * through unchanged: names, numbers and other words that stay the same in
 * every language. Only a tag with no tags inside it, whose text occurs once
 * in the reply, or is a note's number (see findNotes), is put back.
 * Undefined when the result still doesn't keep the source's tags.
 */
export function repairTags(source: string, translation: string): string | undefined {
  const expected = parseTags(source);
  const tree = parseTags(translation);
  if ("problem" in expected || "problem" in tree) return undefined;
  const present = new Set(allTags(tree).map((n) => n.id));
  /** Places in the reply's words, which stay the same as tags go in. */
  const notes = findNotes(source, stripTags(translation));
  let repaired = translation;
  for (const node of allTags(expected)) {
    if (present.has(node.id)) continue;
    const words = plainOf(node).trim();
    if (!words || subtags(node).length > 0) return undefined;
    const at = notes.places.has(node.id)
      ? placeWithTags(repaired, notes.places.get(node.id))
      : (placeBefore(repaired, words, placeWithTags(repaired, notes.next.get(node.id))) ?? onlyPlace(repaired, words));
    if (at === undefined) return undefined;
    const end = at + words.length;
    repaired = `${repaired.slice(0, at)}${wrap(node, words)}${repaired.slice(end)}`;
  }
  return checkTags(source, repaired).ok ? repaired : undefined;
}

/**
 * Whether a reply may have left out words along with a tag: it kept some
 * of the source's tags, so the model saw them, yet left out both ends of
 * another tag with words in it, or left one empty. A small model that
 * drops a tag this way often drops the words inside it too ("See <a1>the
 * guide</a1> (<a2>in French</a2>)" coming back as "Voir <a1>le
 * guide</a1>"), and the other words can't tell. A reply with none of the
 * tags at all, or with a tag opened and never closed, most likely kept its
 * words: the model then left out only the tags.
 */
export function droppedWords(source: string, translation: string): boolean {
  const expected = parseTags(source);
  if ("problem" in expected) return false;
  // A tag counts as kept only in its own kind: a link written as <b1> is not <a1>.
  const kept = new Set([...translation.matchAll(TAG)].map(([, , kind, digits]) => `${kind}${digits}`));
  if (kept.size === 0) return false;
  /** Whether the reply has no words between a tag's ends (false when it hasn't both ends). */
  const empty = (node: TagNode) => {
    const inside = translation.match(new RegExp(`${tag(node.kind, node.id)}([^]*?)${tag(node.kind, node.id, true)}`));
    return inside !== null && !stripTags(inside[1] ?? "").trim();
  };
  // A tag left out inside one that kept its words may still have lost its own, so it counts too.
  return allTags(expected).some(
    (node) => plainOf(node).trim() !== "" && (!kept.has(`${node.kind}${node.id}`) || empty(node)),
  );
}

/**
 * The translation to use for a text with tags: as written when it kept
 * them, with dropped tags put back when repairTags can, and otherwise with
 * its tags stripped, so the text goes in as plain text without formatting.
 * Undefined when the reply may have left out words with a tag (see
 * droppedWords) or left part of a tag as text (see strayBrackets): the
 * text then needs translating again without tags.
 * Tags in a reply to a text that had none are stripped too.
 */
export function keepTags(source: string, translation: string): string | undefined {
  // Text that looks like tags in a source sent without any is the page's own, and stays.
  // Stripped too: a closing tag the reply wrote with nothing to close, left as written by fromWire.
  if (!hasTags(source)) return looksLikeTags(source) ? translation : stripTags(translation).replace(WIRE_TAG, "");
  const tidied = tidyTags(translation);
  const check = checkTags(source, tidied);
  if (!check.ok && check.problem === "source") return translation;
  if (strayBrackets(source, tidied)) return undefined;
  if (check.ok) return tidied;
  const repaired = repairTags(source, tidied);
  if (repaired !== undefined) return repaired;
  return droppedWords(source, tidied) ? undefined : stripTags(translation);
}

const brackets = (text: string) => stripTags(text).match(/[<>]/g)?.length ?? 0;

/**
 * Whether a reply has more "<" or ">" outside its tags than the source: the
 * rest of a tag the model wrote wrongly ("Suisse</a3>>" or "<a3 Suisse"),
 * which would show on the page as text. The words around it can't be
 * trusted to be placed right either, so the text goes again without tags.
 */
export const strayBrackets = (source: string, translation: string) => brackets(translation) > brackets(source);

/**
 * The words of each tag in a text, outer tags first, for tags with words:
 * what placeTags needs translated on its own when a reply lost the tags.
 */
export function tagWords(source: string): string[] {
  const tree = parseTags(source);
  if ("problem" in tree) return [];
  return allTags(tree)
    .map((node) => plainOf(node).trim())
    .filter(Boolean);
}

/** Lower case, letter by letter where that keeps the length, so places found in it are places in the original. */
const lower = (text: string) =>
  text.replace(/./gsu, (c) => {
    const l = c.toLocaleLowerCase();
    return l.length === c.length ? l : c;
  });

/** Punctuation that ends a sentence, as a model may add it to a phrase translated on its own. */
const ENDING = /[\s.。!?！？…]+$/u;

/** A tag with everything inside it left empty. */
const emptied = (node: TagNode): string => wrap(node, subtags(node).map(emptied).join(""));

/** Where words start and end in a text. */
type Span = [start: number, end: number];

/** Which of the places found for neighbouring tags to keep: the most that come in the tags' order, the first of them when several ways keep as many. */
function inOrder(found: readonly (Span | undefined)[]): ReadonlySet<Span> {
  /** The most places that can be kept from each one on, the last tag's first. */
  const runs: [Span, ...Span[]][] = [];
  const longest = (from: number) =>
    runs.filter(([[start]]) => start >= from).reduce<Span[]>((a, b) => (b.length >= a.length ? b : a), []);
  for (const span of found.toReversed()) if (span) runs.push([span, ...longest(span[1])]);
  return new Set(longest(0));
}

/**
 * Where a tag's words went in `text`: their translation on its own
 * (`alone`), or the words as they are, such as a name, where either occurs
 * exactly once as whole words, ignoring case, or right before the note that
 * follows the tag (`note`, see Notes). Undefined when neither does from `from` on.
 */
function findWords(
  text: string,
  words: string,
  alone: ReadonlyMap<string, string>,
  from: number,
  note?: number,
): Span | undefined {
  // A model adds a full stop to a lone phrase now and then; one the words had themselves stays.
  const own = alone.get(words)?.trim();
  const lowered = lower(text);
  for (const candidate of new Set([ENDING.test(words) ? own : own?.replace(ENDING, ""), flatten(words)])) {
    if (!candidate) continue;
    const needle = lower(candidate);
    const at = placeBefore(lowered, needle, note) ?? onlyPlace(lowered, needle);
    if (at !== undefined && at >= from) return [at, at + candidate.length];
  }
  return undefined;
}

/**
 * Puts a text's tags back into a translation that lost them all, as
 * Wikipedia's Content Translation does: each tag's words, translated on
 * their own (`alone`, by those words), are looked for in the translation,
 * and the tag goes around them where they occur exactly once as whole
 * words, in the tags' own order (the page's elements never move). Words
 * that stay the same in every language, such as names, are looked for as
 * they are too, and a note's number where findNotes finds it. A tag whose
 * words can't be found that way is left empty, with its words in the text
 * around it, as when tags are stripped. The translation's text never
 * changes. A tag inside one that can't be placed is left empty with it,
 * since it can only go inside its parent's words.
 * Undefined when no tag could be placed.
 */
export function placeTags(source: string, translation: string, alone: ReadonlyMap<string, string>): string | undefined {
  const tree = parseTags(source);
  if ("problem" in tree || hasTags(translation)) return undefined;
  const notes = findNotes(source, translation);
  let placed = 0;
  /** Places tags in `text`, the part of the translation that starts at `offset`. */
  const place = (nodes: readonly TagNode[], text: string, offset: number): string => {
    const local = (at: number | undefined) =>
      at !== undefined && at >= offset && at < offset + text.length ? at - offset : undefined;
    const found = nodes.map((node): Span | undefined => {
      const words = plainOf(node).trim();
      if (!notes.places.has(node.id)) return findWords(text, words, alone, 0, local(notes.next.get(node.id)));
      const at = local(notes.places.get(node.id));
      return at === undefined ? undefined : [at, at + words.length];
    });
    let out = "";
    let cursor = 0;
    const kept = inOrder(found);
    for (const [i, node] of nodes.entries()) {
      const span = found[i];
      if (!span || !kept.has(span)) {
        out += emptied(node);
        continue;
      }
      placed++;
      const [start, end] = span;
      out += `${text.slice(cursor, start)}${wrap(node, place(subtags(node), text.slice(start, end), offset + start))}`;
      cursor = end;
    }
    return out + text.slice(cursor);
  };
  const result = place(subtags(tree), translation, 0);
  return placed > 0 && checkTags(source, result, { allowEmpty: true }).ok ? result : undefined;
}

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
 * The words to translate on their own to give more of a translation's tags
 * their place (see placeWords): every tag's when it lost them all, and those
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
