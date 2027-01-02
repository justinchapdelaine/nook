// Inline formatting in text sent for translation: a link or other formatting
// is marked with numbered tags, <a1>…</a1> for a link and <b2>…</b2> for
// anything else, and the model is asked to keep them around the words they
// surround. This module owns the format: how tags are written, read, sent to
// the model and checked. keep-tags.ts deals with the tags a reply lost, and
// link-phrases.ts with neighbouring links. Pure functions, so they run in Node.
// Nothing here is ever parsed as HTML: the tags are read with a pattern, and
// the text between them only ever goes into text nodes.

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
 * phrase (see onePhrase in link-phrases.ts). It is whitespace, sent as a
 * plain space (see asSent in translate.ts), and not "\n", where
 * Intl.Segmenter would end a sentence.
 */
export const APART = "\v";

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

/** The same for a reply to a text sent without tags: a closing tag with nothing to close, which fromWire leaves as written, goes too. */
export const stripAllTags = (text: string) => stripTags(text).replace(WIRE_TAG, "");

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
 * (see strayBrackets in keep-tags.ts). Tags already in Nook's spelling pass through.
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

export const subtags = (node: TagTree | TagNode) => node.children.filter((c): c is TagNode => typeof c !== "string");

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
