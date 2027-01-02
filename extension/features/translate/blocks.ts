// The page's text, as blocks: a paragraph, heading, list item, cell or any
// other element that lays out as a block, with the text nodes that belong to
// it directly (not those of a block inside it). This module reads the page,
// formatting.ts marks the formatting in a line's text, and write-blocks.ts
// puts translations in and takes them out again.
import { flatten } from "../../core/tasks/budget";
import { hasWords } from "../../core/tasks/text";
import { isDrawn, isWide, LOOK, looksPlain, NOT_SHOWN, ownText, skipped } from "./elements";
import type { Part, Slot, Token } from "./formatting";
import { formattingOf, looseSpaces, pieceOf } from "./formatting";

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

/** Newlines in text whose CSS shows them, with the spaces around them, such as a list's indents. */
const NEWLINES = /(\s*\n\s*)/;
/** The values of white-space-collapse that show a newline as a line break (white-space: pre, pre-wrap, pre-line, break-spaces). */
const SHOWS_NEWLINES = new Set(["preserve", "preserve-breaks", "break-spaces"]);

/** Display values that keep an element's text in its parent's line. */
const INLINE = new Set(["inline", "contents"]);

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

  let deadline = performance.now() + STEP_MS;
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
    if (performance.now() >= deadline) {
      yield;
      deadline = performance.now() + STEP_MS;
    }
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
