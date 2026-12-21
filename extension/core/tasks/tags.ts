// Inline formatting in text sent for translation: a link or other formatting
// is marked with numbered tags, <a1>…</a1> for a link and <b2>…</b2> for
// anything else, and the model is asked to keep them around the words they
// surround. This module owns the format: it checks that a translation kept
// a text's tags as they were, puts back tags a reply dropped where it can,
// strips them where it can't, and tells when a reply may have dropped words
// along with a tag, so the text goes again without tags. Pure functions, so they run in Node.
// Nothing here is ever parsed as HTML: the tags are read with a pattern, and
// the text between them only ever goes into text nodes.

/** One tag: <a1>, </a1>, <b2>… Only these two letters, numbered from 1. */
export const TAG = /<(\/?)([ab])([1-9]\d*)>/g;

export type TagKind = "a" | "b";

export const tag = (kind: TagKind, id: number, close = false) => `<${close ? "/" : ""}${kind}${id}>`;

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
 * of Nook works with its own tags. The id has no quotes, since a batch goes
 * as JSON, where quotes would come back escaped.
 */
export const toWire = (text: string) =>
  wireable(text)
    ? text.replace(TAG, (_, slash: string, kind: string, id: string) => (slash ? `</${kind}>` : `<${kind} id=${id}>`))
    : text;

/** Whether a text's tags are Nook's own, whole and well nested; page text that only looks like tags (rare: a page about markup) goes as written. */
const wireable = (text: string) => !("problem" in parseTags(text));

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

/**
 * Whether two neighbouring characters belong to one word: letters or digits
 * both, outside Chinese and Japanese, which write words without spaces.
 */
const sameWord = (a = "", b = "") =>
  /^[\p{L}\p{N}]{2}$/u.test(a + b) && !/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u.test(a + b);

/** Where `needle` occurs in `text` as whole words, outside any tag, if it occurs exactly once. */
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
 * in the reply, is put back. Undefined when the result still doesn't keep
 * the source's tags.
 */
export function repairTags(source: string, translation: string): string | undefined {
  const expected = parseTags(source);
  const tree = parseTags(translation);
  if ("problem" in expected || "problem" in tree) return undefined;
  const present = new Set(allTags(tree).map((n) => n.id));
  let repaired = translation;
  for (const node of allTags(expected)) {
    if (present.has(node.id)) continue;
    const words = plainOf(node).trim();
    if (!words || subtags(node).length > 0) return undefined;
    const at = onlyPlace(repaired, words);
    if (at === undefined) return undefined;
    const end = at + words.length;
    repaired = `${repaired.slice(0, at)}${tag(node.kind, node.id)}${words}${tag(node.kind, node.id, true)}${repaired.slice(end)}`;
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

/** Where `needle` occurs in `text` as whole words, ignoring case, if it occurs exactly once. */
function uniquePlace(text: string, needle: string): number | undefined {
  return needle ? onlyPlace(lower(text), lower(needle)) : undefined;
}

/** Punctuation that ends a sentence, as a model may add it to a phrase translated on its own. */
const ENDING = /[\s.。!?！？…]+$/u;

/** A tag with everything inside it left empty. */
const emptied = (node: TagNode): string =>
  `${tag(node.kind, node.id)}${subtags(node).map(emptied).join("")}${tag(node.kind, node.id, true)}`;

/**
 * Puts a text's tags back into a translation that lost them all, as
 * Wikipedia's Content Translation does: each tag's words, translated on
 * their own (`alone`, by those words), are looked for in the translation,
 * and the tag goes around them where they occur exactly once as whole
 * words, in the tags' own order (the page's elements never move). Words
 * that stay the same in every language, such as names, are looked for as
 * they are too. A tag whose words can't be found that way is left empty,
 * with its words in the text around it, as when tags are stripped. The
 * translation's text never changes. A tag inside one that can't be placed
 * is left empty with it, since it can only go inside its parent's words.
 * Undefined when no tag could be placed.
 */
export function placeTags(source: string, translation: string, alone: ReadonlyMap<string, string>): string | undefined {
  const tree = parseTags(source);
  if ("problem" in tree || hasTags(translation)) return undefined;
  let placed = 0;
  const place = (nodes: readonly TagNode[], text: string): string => {
    let out = "";
    let cursor = 0;
    for (const node of nodes) {
      const words = plainOf(node).trim();
      // A model adds a full stop to a lone phrase now and then; one the words had themselves stays.
      const own = alone.get(words)?.trim();
      const candidates = new Set([ENDING.test(words) ? own : own?.replace(ENDING, ""), words]);
      let found: [number, number] | undefined;
      for (const candidate of candidates) {
        if (!candidate) continue;
        const at = uniquePlace(text, candidate);
        if (at !== undefined && at >= cursor) {
          found = [at, at + candidate.length];
          break;
        }
      }
      if (!found) {
        out += emptied(node);
        continue;
      }
      placed++;
      const [start, end] = found;
      out += `${text.slice(cursor, start)}${tag(node.kind, node.id)}${place(subtags(node), text.slice(start, end))}${tag(node.kind, node.id, true)}`;
      cursor = end;
    }
    return out + text.slice(cursor);
  };
  const result = place(subtags(tree), translation);
  return placed > 0 && checkTags(source, result, { allowEmpty: true }).ok ? result : undefined;
}
