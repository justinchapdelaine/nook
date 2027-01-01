// What becomes of a text's tags (see tags.ts) in its translation: they stay as
// the reply has them, dropped ones are put back where that can be done, and
// otherwise they are stripped. Also tells when a reply may have dropped words
// along with a tag, so the text goes again without tags. Pure functions, so
// they run in Node.
import { flatten } from "./budget";
import type { TagNode } from "./tags";
import {
  allTags,
  checkTags,
  hasTags,
  looksLikeTags,
  parseTags,
  plainOf,
  stripTags,
  subtags,
  TAG,
  tag,
  tidyTags,
  WIRE_TAG,
  wrap,
} from "./tags";
import { sameWord } from "./text";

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
export function findWords(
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
