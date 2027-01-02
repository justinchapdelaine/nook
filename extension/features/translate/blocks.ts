// The page's text, as blocks: a paragraph, heading, list item, cell or any
// other element that lays out as a block, with the text nodes that belong to
// it directly (not those of a block inside it). This module reads the page;
// write-blocks.ts puts translations in and takes them out again.
import { flatten } from "../../core/tasks/budget";
import type { TagKind } from "../../core/tasks/tags";
import { APART, looksLikeTags, wrap } from "../../core/tasks/tags";
import { hasLetters, hasWords } from "../../core/tasks/text";

/** Elements whose text is never translated, along with everything inside them. */
const SKIP = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "CODE",
  "PRE",
  "KBD",
  "SAMP",
  "VAR",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "IFRAME",
  "CANVAS",
  "VIDEO",
  "AUDIO",
  "OBJECT",
  "svg",
  "math",
]);

/** Those of them that show nothing. */
const NOT_SHOWN = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

export interface Block {
  element: Element;
  /** The block's own text nodes, in document order. */
  nodes: Text[];
  /** Each node's text before Nook touched it. */
  originals: string[];
  /** The block's text: the nodes' text with whitespace, line breaks included, collapsed. */
  text: string;
  /** The lines the page shows its text on, those with words to translate. */
  lines: Line[];
  /** Text nodes Nook added to the block (see setTranslation in write-blocks.ts). */
  added: Text[];
  /** Text nodes of the page's that hold only a space, emptied while the translation is in (see settleSpaces there). */
  emptied: Map<Text, Emptied>;
  /** The lines whose translation went whole in a node Nook added, by that node, with their own text emptied. */
  whole: Map<Text, Line>;
}

/** What an emptied space held and where it stood, to put it back. */
export interface Emptied {
  text: string;
  parent: Node | null;
  previous: Node | null;
  next: Node | null;
}

/**
 * A line of a block: its text up to a line break the page shows, a <br> or a
 * newline where the CSS keeps those. A line too long for the page's width is
 * still one. The breaks are the page's and stay where they are: only the
 * text between them is translated.
 */
export interface Line {
  /**
   * The text to translate, with its formatting marked by tags when it has
   * any. A space in it may be APART, which translateBlock sends as a plain
   * one; the text must be flattened before it is shown.
   */
  source: string;
  /** The line's links and other inline formatting, when it has any (see formattingOf). */
  format: Slot | undefined;
  /** Whether a blank line, or one with no words, comes between it and the line before. */
  apart: boolean;
  parts: Part[];
  /** The spaces between its parts that are nodes of their own and may be emptied (see looseSpaces). */
  spaces: Text[];
  /** The nodes that hold the line breaks before and after it, when it has them. */
  start: Node | undefined;
  end: Node | undefined;
}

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

/** Newlines in text whose CSS shows them, with the spaces around them, such as a list's indents. */
const NEWLINES = /(\s*\n\s*)/;
/** The values of white-space-collapse that show a newline as a line break (white-space: pre, pre-wrap, pre-line, break-spaces). */
const SHOWS_NEWLINES = new Set(["preserve", "preserve-breaks", "break-spaces"]);

/** What a block's lines are made of, in order: text, a space (whitespace, or anything else that takes no part), or line breaks. */
interface Token {
  node: Node;
  part?: Part;
  breaks?: number;
  /** The node, when it is a space that shows (see Space). */
  space?: Text | undefined;
  /** Set when it stays as it is (see Fixed). */
  fixed?: Fixed["fixed"] | undefined;
}

function skipped(element: Element): boolean {
  if (SKIP.has(element.tagName) || element.getAttribute("translate")?.toLowerCase() === "no") return true;
  if (element.classList.contains("notranslate")) return true;
  return element instanceof HTMLElement && element.isContentEditable;
}

/** Display values that keep an element's text in its parent's line. */
const INLINE = new Set(["inline", "contents"]);

/**
 * Whether a pseudo-element draws a separator, such as " · " or ", ".
 * Only a quoted string counts (not none, normal, counters or images), and
 * only with punctuation in it: an icon font's private-use character, or ""
 * from a clearfix, isn't a separator.
 */
const separator = (element: Element, pseudo: "::before" | "::after") => {
  const quoted = getComputedStyle(element, pseudo).content.match(/^"(.*)"$/s)?.[1];
  return quoted !== undefined && /[\p{P}|]/u.test(quoted);
};

/**
 * Whether an inline element still starts a block of its own: a list item,
 * which is a separate text even when the list is laid out on one line, or an
 * element whose CSS draws separators around it (horizontal lists of links,
 * dates followed by " : "). Taking its text as part of its parent's would
 * run the separate texts together in what is sent, and the emptied elements
 * would leave their separators behind after the translation.
 */
const ownText = (element: Element) =>
  element.tagName === "LI" || separator(element, "::before") || separator(element, "::after");

/** What makes a span's text look different from the text around it, or does something of its own when pointed at. */
const LOOK = [
  "color",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-variant-caps",
  "text-transform",
  "letter-spacing",
  "text-shadow",
  "visibility",
  "cursor",
] as const;
/** The same, for what a span doesn't take over from the element around it, with the value that shows nothing. */
const OWN_LOOK = {
  "background-color": "rgba(0, 0, 0, 0)",
  "background-image": "none",
  opacity: "1",
  "text-decoration-line": "none",
  "vertical-align": "baseline",
  "border-inline-width": "0px",
  "border-block-width": "0px",
  "margin-inline": "0px",
  "padding-inline": "0px",
  "box-shadow": "none",
  "outline-style": "none",
  position: "static",
} as const;

/** Those that show even on a space. */
const DRAWN = [
  "background-color",
  "background-image",
  "text-decoration-line",
  "border-inline-width",
  "border-block-width",
  "box-shadow",
  "outline-style",
] as const;

/** Whether a space in `parent` is all there is in a link, or in an element that draws something, such as a colour swatch. */
function isDrawn(parent: Element, block: Element): boolean {
  // An empty element or a comment may sit beside the space. The text of an element with many children isn't read, as a
  // long page inside one would be read again for each of its spaces.
  const alone = (e: Element) => e.childNodes.length < 5 && !e.textContent.trim();
  for (let e: Element | null = parent; e && e !== block && alone(e); e = e.parentElement) {
    const style = getComputedStyle(e);
    if (e.tagName === "A" || DRAWN.some((name) => style.getPropertyValue(name) !== OWN_LOOK[name])) return true;
  }
  return false;
}

/** Whether a space is a width the page wants, such as a blank to fill in: several spaces that don't collapse. */
const isWide = (space: string, keepsSpaces: boolean) =>
  /\u00a0\s*\u00a0/.test(space) || (keepsSpaces && /\s\s|\t/.test(space));

/** Whether an element has a tooltip, role, focus or action of its own. */
const hasOwnUse = (element: Element) =>
  element
    .getAttributeNames()
    .some((name) => /^(title|role|tabindex|aria-.+|on.+|data-.*(tooltip|toggle).*)$/.test(name));

/**
 * Whether a span shows no difference from the text around it (`around`, the
 * parent's LOOK values), as sites' templates and editors leave in many
 * places (around a bracket, an apostrophe or a few words). Its text needs no
 * tag: each one is another for the model to lose, and splits what it reads
 * ("l'<b1>…"). A span keeps its tag when it has a tooltip, role, focus or action of its own, something
 * drawn next to its text (an icon), or only a number, such as a count of
 * likes that the page's script reads back and adds to.
 */
function looksPlain(element: Element, style: CSSStyleDeclaration, around: readonly string[]): boolean {
  if (hasOwnUse(element)) return false;
  const numberAlone = (text: string) => /\p{N}/u.test(text) && !hasLetters(text);
  return (
    LOOK.every((name, i) => style.getPropertyValue(name) === around[i]) &&
    Object.entries(OWN_LOOK).every(([name, none]) => style.getPropertyValue(name) === none) &&
    !numberAlone(element.textContent) &&
    ["::before", "::after"].every((pseudo) => /^(none|normal)$/.test(getComputedStyle(element, pseudo).content))
  );
}

/**
 * Collects the blocks under `root` (an element, or a text node a page
 * added), with the elements' layout read once each. Only nodes accepted by
 * `include` are taken, so text already collected, or added by Nook, isn't
 * collected again. Text inside a page's own shadow roots isn't reached.
 *
 * An element's text on either side of a block inside it (text, then a
 * paragraph, then more text) makes two blocks, each translated in its own
 * place. In the text sent, the whitespace between nodes counts as a space,
 * so "<b>a</b> <i>b</i>" isn't sent as "ab".
 */
export function collectBlocks(root: Node, include: (node: Text) => boolean = () => true): Block[] {
  const steps = walk(root, include);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Longest the walk works before giving way, so a long page doesn't hold the main thread in one long task. */
const STEP_MS = 50;

/** collectBlocks for a whole page, or a large part a page adds: the same blocks, with the walk giving way to the page's own work as it goes. */
export async function collectBlocksPaced(root: Node, include: (node: Text) => boolean = () => true): Promise<Block[]> {
  const steps = walk(root, include);
  let step = steps.next();
  while (!step.done) {
    await scheduler.yield();
    step = steps.next();
  }
  return step.value;
}

/** The walk behind collectBlocks, pausing (a bare yield) after about STEP_MS of work. */
function* walk(root: Node, include: (node: Text) => boolean): Generator<void, Block[]> {
  const blockOf = new Map<Element, Element>();
  /** Elements that start a line of their own: a block inside a block, not an inline-block within a line. */
  const breaksLine = new Set<Element>();
  /** Spans that look like the text around them (see looksPlain). */
  const plain = new Set<Element>();
  /** Elements whose own text has no size, such as brackets around a footnote number that only show when copied. */
  const unseen = new Set<Element>();
  /** Elements whose CSS shows the newlines in their text as line breaks. */
  const showsNewlines = new Set<Element>();
  /** Those whose CSS keeps every space too. */
  const keepsSpaces = new Set<Element>();
  /** Skipped elements the walk came across. */
  const leftOut = new Set<Element>();
  /** Each parent's LOOK values, read once for all its spans. */
  const looks = new Map<Element, string[]>();
  const lookOf = (element: Element): string[] => {
    const known = looks.get(element);
    if (known) return known;
    const style = getComputedStyle(element);
    const look = LOOK.map((name) => style.getPropertyValue(name));
    looks.set(element, look);
    return look;
  };
  const nearestBlock = (element: Element): Element => {
    const known = blockOf.get(element);
    if (known) return known;
    const parent = element.parentElement;
    const style = getComputedStyle(element);
    const { display, fontSize } = style;
    if (fontSize === "0px") unseen.add(element);
    const collapse = style.getPropertyValue("white-space-collapse");
    if (SHOWS_NEWLINES.has(collapse)) showsNewlines.add(element);
    if (SHOWS_NEWLINES.has(collapse) && collapse !== "preserve-breaks") keepsSpaces.add(element);
    if (!display.startsWith("inline") && !INLINE.has(display)) breaksLine.add(element);
    const inline = parent && element !== document.body && INLINE.has(display) && !ownText(element);
    if (inline && element.tagName === "SPAN" && looksPlain(element, style, lookOf(parent))) plain.add(element);
    const block = inline ? nearestBlock(parent) : element;
    blockOf.set(element, block);
    return block;
  };

  interface Run {
    element: Element;
    nodes: Text[];
    /** Each node's text when the walk took it. */
    originals: string[];
    tokens: Token[];
  }
  const runs: Run[] = [];
  /** Each block's run still taking text: until a block that starts a line of its own comes between. */
  const open = new Map<Element, Run>();
  const take = (node: Text) => {
    const parent = node.parentElement;
    if (!parent || !include(node)) return;
    const element = nearestBlock(parent);
    let run = open.get(element);
    const breaks = (space: string) => (showsNewlines.has(parent) ? space.split("\n").length - 1 : 0);
    if (!node.data.trim()) {
      const shows = !unseen.has(parent);
      const fixed = shows && (isWide(node.data, keepsSpaces.has(parent)) || isDrawn(parent, element));
      run?.tokens.push({
        node,
        breaks: breaks(node.data),
        space: shows ? node : undefined,
        fixed: fixed ? " " : undefined,
      });
      return;
    }
    if (unseen.has(parent)) return;
    if (!run) {
      run = { element, nodes: [], originals: [], tokens: [] };
      runs.push(run);
      open.set(element, run);
    }
    run.nodes.push(node);
    run.originals.push(node.data);
    const texts = showsNewlines.has(parent) ? node.data.split(NEWLINES) : [node.data];
    let start = 0;
    for (const text of texts) {
      if (text.trim()) run.tokens.push({ node, part: { node, text, start } });
      else if (text) run.tokens.push({ node, breaks: breaks(text) });
      start += text.length;
    }
  };
  /** Notes code, a picture and the like within a line (see Fixed). */
  const stays = (element: Element) => {
    const parent = element.parentElement;
    if (parent) open.get(nearestBlock(parent))?.tokens.push({ node: element, fixed: "" });
  };
  /**
   * An element the walk reaches. Code, a picture and the like are noted, as
   * the spaces around them stay. A <br> ends a line of its block's run,
   * unless the page hides it (as many do on wide or narrow screens). A
   * block on its own line ends the runs open around it; one within a line
   * (an inline-block, a list item or a separated item laid out inline) ends
   * its parent block's run, so the text on either side is translated each
   * in its own place rather than run together around it.
   */
  const reach = (element: Element) => {
    const parent = element.parentElement;
    if (element.tagName === "BR") {
      const run = parent && open.get(nearestBlock(parent));
      run?.tokens.push({ node: element, breaks: getComputedStyle(element).display === "none" ? 0 : 1 });
    } else if (leftOut.has(element)) {
      if (!NOT_SHOWN.has(element.tagName) && getComputedStyle(element).display !== "none") stays(element);
    } else if (nearestBlock(element) === element) {
      if (breaksLine.has(element)) open.clear();
      else if (parent) open.delete(nearestBlock(parent));
    } else if (element.tagName === "IMG") {
      stays(element);
    }
  };

  // A root inside a skipped element (a page can add text anywhere) has nothing to collect.
  for (let e = root instanceof Element ? root : root.parentElement; e; e = e.parentElement) if (skipped(e)) return [];
  if (root instanceof Text) {
    take(root);
  } else if (root instanceof Element) {
    const nodes: Node[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        if (!(node instanceof Element && skipped(node))) return NodeFilter.FILTER_ACCEPT;
        // Listed without what is inside it.
        nodes.push(node);
        leftOut.add(node);
        return NodeFilter.FILTER_REJECT;
      },
    });
    // The tree is listed first, in one go, and the slow part (reading each element's style) is
    // spread out after: a page that changes its DOM during a break can't send the walk astray.
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
    let deadline = performance.now() + STEP_MS;
    for (const node of nodes) {
      if (performance.now() >= deadline) {
        yield;
        deadline = performance.now() + STEP_MS;
      }
      if (node instanceof Text) take(node);
      else if (node instanceof Element) reach(node);
    }
  }

  const blocks: Block[] = [];
  for (const { element, nodes, originals, tokens } of runs) {
    const lines = linesOf(element, nodes, tokens, plain);
    if (lines.length === 0) continue;
    const text = textOf(tokens);
    // The text as read: a page that changed it during a break shows as a node whose data differs (see collectChanges).
    blocks.push({ element, nodes, originals, text, lines, added: [], emptied: new Map(), whole: new Map() });
  }
  return blocks;
}

/** The text of some of a block's tokens, with a space for whatever else stands between them, but for code and pictures. */
const textOf = (tokens: readonly Token[]) => flatten(tokens.map((t) => t.part?.text ?? t.fixed ?? " ").join(""));

/** A block's lines with words to translate, from its tokens. */
function linesOf(
  element: Element,
  nodes: readonly Text[],
  tokens: readonly Token[],
  plain: ReadonlySet<Element>,
): Line[] {
  const lines: Line[] = [];
  let line: Token[] = [];
  let start: Node | undefined;
  /** Tags are numbered through the block, since its lines may be sent together. */
  let nextId = 1;
  /** Whether a line with no words came since the last one kept. */
  let apart = false;
  const finish = (end?: Node) => {
    const text = textOf(line);
    if (!hasWords(text)) {
      apart = true;
      return;
    }
    const format = formattingOf(element, line, plain, nextId, nodes);
    if (format) nextId = format.nextId;
    const parts = line.flatMap((t) => t.part ?? []);
    const between = line.slice(
      line.findIndex((t) => t.part),
      line.findLastIndex((t) => t.part),
    );
    const spaces = looseSpaces(between.map(pieceOf));
    lines.push({ source: format?.tagged ?? text, format: format?.root, apart, parts, spaces, start, end });
    apart = false;
  };
  for (const token of tokens) {
    if (!token.breaks) {
      line.push(token);
      continue;
    }
    finish(token.node);
    line = [];
    start = token.node;
    if (token.breaks > 1) apart = true;
  }
  finish();
  return lines;
}

export const isSlot = (child: Gap | Slot): child is Slot => !Array.isArray(child);
export const isText = (each: Gap[number]): each is Part => "text" in each;
export const isFixed = (each: Gap[number]): each is Fixed => "fixed" in each;
/** What a token is in a gap. */
const pieceOf = ({ part, space, fixed }: Token): Gap[number] => part ?? (fixed === undefined ? { space } : { fixed });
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
function formattingOf(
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

/** The child of `parent` that is `node` or holds it, or null when none does. */
export function childHolding(parent: Node, node: Node | undefined): Node | null {
  let child: Node | null = node ?? null;
  while (child && child.parentNode !== parent) child = child.parentNode;
  return child;
}
