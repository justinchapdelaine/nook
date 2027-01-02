// The formatting inside a line of a block: which elements (links, bold, other
// styled spans) get a tag in the text sent for translation, and which text
// joins the text around it instead, such as the two parts of an ordinal.
import type { TagKind } from "../../core/tasks/tags";
import { APART, looksLikeTags, wrap } from "../../core/tasks/tags";
import { childHolding, hasOwnUse, skipped } from "./elements";

/** A text node's text on one line: all of it, unless the node holds newlines the page shows. */
export interface Part {
  node: Text;
  text: string;
  /** Where it starts in the node's text. */
  start: number;
}

/** A space between texts: a text node with only whitespace, or undefined for one that doesn't show (a <br> the page hides, or text with no size). */
interface Space {
  space: Text | undefined;
}

/**
 * Something between texts that stays as it is, along with the spaces around
 * it: code, a picture, or a space that is more than one between words (see
 * isWide and isDrawn). `fixed` is the text it counts as.
 */
interface Fixed {
  fixed: "" | " ";
}

/**
 * A formatted element in a block, or the block itself, whose text goes
 * between the tags. Elements that only wrap one other (a link around a
 * span) are one slot, and so one tag.
 */
export interface Slot {
  /** The outermost of its elements, next to which text Nook adds goes. */
  outer: Element;
  /** The innermost, which holds its text nodes and the slots inside it. */
  inner: Element;
  kind: TagKind;
  /** Whether all of its elements look like the text around them (see looksPlain). */
  plain: boolean;
  /** In order: gaps of text between its tags, and the slots inside it. */
  children: (Gap | Slot)[];
}
export type Gap = (Part | Space | Fixed)[];

/** What a block's lines are made of, in order: text, a space (whitespace, or anything else that takes no part), or line breaks. */
export interface Token {
  node: Node;
  part?: Part;
  breaks?: number;
  /** The node, when it is a space that shows (see Space). */
  space?: Text | undefined;
  /** Set when it stays as it is (see Fixed). */
  fixed?: Fixed["fixed"] | undefined;
}

export const isSlot = (child: Gap | Slot): child is Slot => !Array.isArray(child);
export const isText = (each: Gap[number]): each is Part => "text" in each;
export const isFixed = (each: Gap[number]): each is Fixed => "fixed" in each;
/** What a token is in a gap. */
export const pieceOf = ({ part, space, fixed }: Token): Gap[number] =>
  part ?? (fixed === undefined ? { space } : { fixed });
const hasText = (slot: Slot): boolean => slot.children.some((c) => (isSlot(c) ? hasText(c) : c.some(isText)));

/** Adds a child to a slot's children: a gap after another gap joins it. */

function append(children: (Gap | Slot)[], child: Gap | Slot): void {
  const last = children.at(-1);
  if (!isSlot(child) && last && !isSlot(last)) last.push(...child);
  else children.push(isSlot(child) ? child : [...child]);
}

/** Whether an element, or the one element it wraps, holds a text node and nothing else: no line break, code or picture. */
function onlyText(element: Element): boolean {
  let node: Node | null = element;
  while (node?.childNodes.length === 1) node = node.firstChild;
  return node instanceof Text;
}

/** Elements that set the links on either side apart, or a link inside from the text around it, besides skipped ones. */
const SPLITS = new Set(["IMG", "SUP", "SUB"]);

/**
 * Whether two slots are links set apart in the page, so they can't be one
 * phrase (see joinLinks): on either side of code or a picture, or one of
 * them in a superscript, as a footnote is. Comments and elements that only
 * wrap or space the links don't count.
 */
function areApart(a: Gap | Slot | undefined, b: Gap | Slot | undefined): boolean {
  if (!a || !b || !isSlot(a) || !isSlot(b) || a.kind !== "a" || b.kind !== "a") return false;
  const splits = (element: Element) => SPLITS.has(element.tagName) || skipped(element);
  for (let node: Node | null = a.outer; node; node = node === b.outer ? null : node.nextSibling)
    if (node instanceof Element && [node, ...node.querySelectorAll("*")].some(splits)) return true;
  return false;
}

/** A Roman numeral with an I, V or X, so not an initial or a title, such as the "M" of "Mᵉ" (Maître). */
const ROMAN = /[LCDM]*[IVX][IVXLCDM]*/;
/** A number at the end of a text that an ordinal's ending may follow. */
const NUMBER = new RegExp(`(?<![\\p{L}\\p{N}])(?:\\d+|${ROMAN.source})$`, "u");
/** Digits that a lone "e" may make an ordinal. After a year, a price or a decimal it is more likely a note's letter. */
const BEFORE_E = /(?<!\d|\d[.,]|\p{Sc}[\s\d]{0,12})\d{1,3}$/u;
/** A Roman numeral in an element of its own. One in digits may be a count that the page's script reads back (see looksPlain). */
const ROMAN_ALONE = new RegExp(`^${ROMAN.source}$`);
/** The raised endings of ordinals in French, English and Dutch. Not any letters, since the "n" of 2ⁿ means something else. */
const ORDINAL_ENDING = /^(?:st|nd|rd|th|de|ste|ers?|res?|ères?|nde?s?|i?[èe]mes?|es?)$/;

/** Whether two texts, if there are two, sit in neighbouring children of `parent`. */
const touch = (parent: Element, a: Part | undefined, b: Part | undefined) =>
  !a || !b || childHolding(parent, a.node)?.nextSibling === childHolding(parent, b.node);

/** The gap in a slot that holds only a text node and isn't a link. */
const textAlone = (child: Gap | Slot | undefined): Gap | undefined => {
  const [only] = child && isSlot(child) && child.kind === "b" && onlyText(child.outer) ? child.children : [];
  return only && !isSlot(only) ? only : undefined;
};

/** All of a slot's elements, the innermost first. */
function elementsOf({ outer, inner }: Slot): Element[] {
  const elements = [inner];
  for (let e = inner.parentElement; e && elements.at(-1) !== outer; e = e.parentElement) elements.push(e);
  return elements;
}

/** Whether a slot's text is raised, and not lowered or in line as in a formula. Many sites raise a <sup> by other means than its own style. */
const isRaised = (slot: Slot) =>
  elementsOf(slot).some((e) => e.tagName === "SUP" || getComputedStyle(e).verticalAlign === "super");

/** Whether a slot can be left empty: it has no tooltip or action of its own, and no padding or border, which would still show, as a badge's does. */
const canEmpty = (slot: Slot) =>
  elementsOf(slot).every((e) => {
    const { paddingInline, borderInlineWidth } = getComputedStyle(e);
    return !hasOwnUse(e) && paddingInline === "0px" && borderInlineWidth === "0px";
  });

/** Whether the text right after one in a line starts with a space and a word. */
const beforeWord = (text: Part, line: readonly Token[]) => {
  const at = line.findIndex((t) => t.part === text);
  return /^\s+\p{L}/u.test(
    line
      .slice(at + 1, at + 4)
      .map((t) => t.part?.text ?? " ")
      .join(""),
  );
};

/** Whether a slot's text makes an ordinal of the number before it, `number`. */
function endsOrdinal(slot: Slot, text: Part, number: string, line: readonly Token[]): boolean {
  if (!ORDINAL_ENDING.test(text.text) || !NUMBER.test(number)) return false;
  // A lone "e" after digits may also be a note's letter or an exponent.
  const unsure = text.text === "e" && /\d$/.test(number);
  if (unsure && !(BEFORE_E.test(number) && beforeWord(text, line))) return false;
  return isRaised(slot) && canEmpty(slot);
}

/**
 * The same children, with each slot that needs no tag and holds only a text
 * node made part of the gaps next to it: a plain one (see looksPlain), or
 * one that only sets the two parts of an ordinal apart, such as the small
 * capitals and the raised "e" of "XXIe". Tagged, the model reads two words
 * there, and translates both ("21st" and "century", or "22nd" and "th").
 *
 * The translation of a gap goes in one of its nodes, so a slot joins only
 * text it touches in the page: a space, a line break, code or a picture in
 * between would end up on the wrong side of the words. An ordinal's parts
 * join together or not at all.
 */
function joinPlain(parent: Element, children: readonly (Gap | Slot)[], line: readonly Token[]): (Gap | Slot)[] {
  const lastText = (child: Gap | Slot | undefined) => (child && !isSlot(child) ? child.findLast(isText) : undefined);
  const joined: (Gap | Slot)[] = [];
  children.forEach((child, i) => {
    const next = children[i + 1];
    const gap = textAlone(child);
    const text = gap?.find(isText);
    if (
      !isSlot(child) ||
      !gap ||
      !text ||
      !touch(parent, text, next && !isSlot(next) ? next.find(isText) : undefined)
    ) {
      append(joined, child);
      return;
    }
    const last = joined.at(-1);
    const before = lastText(last);
    if (last && isSlot(last)) {
      // A number in an element of its own was left as a slot until its ending came.
      const number = textAlone(last);
      const numeral = lastText(number);
      const joins =
        number &&
        numeral &&
        ROMAN_ALONE.test(numeral.text) &&
        touch(parent, lastText(joined.at(-2)), numeral) &&
        touch(parent, numeral, text) &&
        endsOrdinal(child, text, numeral.text, line) &&
        canEmpty(last);
      if (joins) {
        joined.pop();
        append(joined, number);
        append(joined, gap);
        return;
      }
    }
    const untagged = child.plain || (before && endsOrdinal(child, text, before.text, line));
    append(joined, untagged && touch(parent, before, text) ? gap : child);
  });
  return joined;
}

/**
 * Tidies a slot's tree, from the bottom up: a slot with no text becomes its
 * spaces, neighbouring gaps join, and a slot whose only content is one other
 * slot takes that slot's place (a link around a span is one tag, not two).
 * A plain slot joins the text around it (see joinPlain), unless it is all
 * there is: the translation then stays inside it.
 */
function tidy(slot: Slot, line: readonly Token[]): void {
  for (const child of slot.children) if (isSlot(child)) tidy(child, line);
  const children: (Gap | Slot)[] = [];
  for (const c of slot.children.flatMap((c) => (!isSlot(c) || hasText(c) ? [c] : c.children))) append(children, c);
  const content = children.filter((c) => isSlot(c) || c.some(isText));
  const [only] = content;
  if (content.length === 1 && only && isSlot(only)) {
    slot.inner = only.inner;
    if (only.kind === "a") slot.kind = "a";
    slot.plain &&= only.plain;
    slot.children = only.children;
  } else {
    slot.children = joinPlain(slot.inner, children, line);
  }
}

/**
 * A line's formatting, from its text and the spaces between: each inline
 * element they sit in becomes a tagged slot, and the line's text gets tags
 * (see core/tasks/tags.ts) around each, numbered from `firstId`. Undefined
 * when the line has none worth marking, or when its own text looks like
 * tags. One formatted element around all of the line needs no tag, but is
 * kept as where the translation goes, so a link stays a link; only a link
 * that leaves out other lines of the block (`all` its text) gets one, so its
 * words are known when a sentence runs over several lines.
 */
export function formattingOf(
  element: Element,
  tokens: readonly Token[],
  plain: ReadonlySet<Element>,
  firstId: number,
  all: readonly Text[],
): { tagged: string; root: Slot; nextId: number } | undefined {
  // Most lines have all their text directly in the block element: nothing to mark.
  if (tokens.every((t) => t.node.parentElement === element)) return undefined;
  let root: Slot = { outer: element, inner: element, kind: "b", plain: false, children: [] };
  for (const token of tokens) {
    const { node, part } = token;
    if (part && looksLikeTags(part.text)) return undefined;
    const path: Element[] = [];
    for (let e = node.parentElement; e && e !== element; e = e.parentElement) path.push(e);
    path.reverse();
    let slot = root;
    for (const e of path) {
      const last = slot.children.at(-1);
      if (last && isSlot(last) && last.outer === e) {
        slot = last;
      } else {
        const child: Slot = {
          outer: e,
          inner: e,
          kind: e.tagName === "A" ? "a" : "b",
          plain: plain.has(e),
          children: [],
        };
        slot.children.push(child);
        slot = child;
      }
    }
    append(slot.children, [pieceOf(token)]);
  }
  tidy(root, tokens);
  const { inner } = root;
  const outer = childHolding(element, inner);
  if (root.kind === "a" && outer instanceof Element && !all.every((node) => inner.contains(node)))
    root = { outer: element, inner: element, kind: "b", plain: false, children: [{ ...root, outer }] };
  // No tags, and no wrapper around all of the text (a link with a line break in it) to keep the translation in.
  if (!root.children.some(isSlot) && root.inner === element) return undefined;
  let nextId = firstId;
  const serialize = (slot: Slot): string =>
    slot.children
      .map((c, i) => {
        if (!isSlot(c)) {
          const text = c.map((n) => (isText(n) ? n.text : isFixed(n) ? n.fixed : " ")).join("");
          return text && !c.some(isText) && areApart(slot.children[i - 1], slot.children[i + 1]) ? APART : text;
        }
        const id = nextId++;
        return wrap({ kind: c.kind, id }, serialize(c));
      })
      .join("");
  const tagged = serialize(root).replace(/\s+/g, (space) => (space.includes(APART) ? APART : " "));
  return { tagged: tagged.trim(), root, nextId };
}

/** The spaces in a gap that show and may be emptied: all but those with something that stays (see Fixed) between the same two texts. */
export function looseSpaces(gap: Gap): Text[] {
  const runs: Gap[] = [[]];
  for (const each of gap) {
    if (isText(each)) runs.push([]);
    else runs.at(-1)?.push(each);
  }
  return runs.flatMap((run) =>
    run.some(isFixed) ? [] : run.flatMap((each) => ("space" in each ? (each.space ?? []) : [])),
  );
}
