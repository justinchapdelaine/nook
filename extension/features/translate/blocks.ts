// The page's text, as blocks: a paragraph, heading, list item, cell or any
// other element that lays out as a block, with the text nodes that belong to
// it directly (not those of a block inside it). Translation swaps the text
// of those same nodes and Show original swaps it back, so the page's
// elements, listeners and state are never rebuilt. Model output only ever
// goes into text nodes.
import type { TagKind, TagNode, TagTree } from "../../core/tasks/tags";
import { checkTags, looksLikeTags, plainOf, stripTags, tag } from "../../core/tasks/tags";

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

export interface Block {
  element: Element;
  /** The block's own text nodes, in document order. */
  nodes: Text[];
  /** Each node's text before Nook touched it. */
  originals: string[];
  /** The block's text: the nodes' text with whitespace collapsed. */
  text: string;
  /** The block's links and other inline formatting, when it has any (see formattingOf). */
  format?: Format;
  /** Text nodes Nook added to the block (see setTranslation). */
  added: Text[];
  /**
   * Whether the translation went in with its formatting. Without it, Nook's
   * own added node holds the whole translation and the block's nodes are
   * emptied.
   */
  formatted?: boolean;
}

/** The text to send for a block: with its formatting marked by tags, when it has any. */
export const sourceOf = (block: Block) => block.format?.tagged ?? block.text;

/**
 * A block's inline formatting: its text with tags (see core/tasks/tags.ts)
 * around each link or formatted element, and where each tag's text goes.
 */
export interface Format {
  tagged: string;
  root: Slot;
}

/**
 * A formatted element in a block, or the block itself, whose text goes
 * between the tags. Elements that only wrap one other (a link around a
 * span) are one slot, and so one tag.
 */
interface Slot {
  /** The outermost of its elements, next to which text Nook adds goes. */
  outer: Element;
  /** The innermost, which holds its text nodes and the slots inside it. */
  inner: Element;
  kind: TagKind;
  /** In order: gaps of text nodes between its tags (null for a space or line break), and the slots inside it. */
  children: (Gap | Slot)[];
}
type Gap = (Text | null)[];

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

const hasLetters = (text: string) => /\p{L}/u.test(text);

/**
 * Collects the blocks under `root` (an element, or a text node a page
 * added), with the elements' layout read once each. Only nodes accepted by
 * `include` are taken, so text already collected, or added by Nook, isn't
 * collected again. Text inside a page's own shadow roots isn't reached.
 *
 * An element's text on either side of a block inside it (text, then a
 * paragraph, then more text) makes two blocks, each translated in its own
 * place. In the text sent, the whitespace between nodes and line breaks
 * count as spaces, so "<b>a</b> <i>b</i>" isn't sent as "ab".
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
  const nearestBlock = (element: Element): Element => {
    const known = blockOf.get(element);
    if (known) return known;
    const parent = element.parentElement;
    const { display } = getComputedStyle(element);
    if (!display.startsWith("inline") && !INLINE.has(display)) breaksLine.add(element);
    const inline = parent && element !== document.body && INLINE.has(display) && !ownText(element);
    const block = inline ? nearestBlock(parent) : element;
    blockOf.set(element, block);
    return block;
  };

  interface Run {
    element: Element;
    nodes: Text[];
    /** Each node's text when the walk took it. */
    originals: string[];
    /** The text of the nodes, with a space where whitespace or a line break came between them. */
    parts: string[];
    /** The nodes, and the whitespace nodes and line breaks between them, in order. */
    tokens: Node[];
  }
  const runs: Run[] = [];
  /** Each block's run still taking text: until a block that starts a line of its own comes between. */
  const open = new Map<Element, Run>();
  const take = (node: Text) => {
    const parent = node.parentElement;
    if (!parent || !include(node)) return;
    const element = nearestBlock(parent);
    let run = open.get(element);
    if (!node.data.trim()) {
      run?.parts.push(" ");
      run?.tokens.push(node);
      return;
    }
    if (!run) {
      run = { element, nodes: [], originals: [], parts: [], tokens: [] };
      runs.push(run);
      open.set(element, run);
    }
    run.nodes.push(node);
    run.originals.push(node.data);
    run.parts.push(node.data);
    run.tokens.push(node);
  };
  /**
   * An element the walk reaches: a line break spaces its block's run. A
   * block on its own line ends the runs open around it; one within a line
   * (an inline-block, a list item or a separated item laid out inline) ends
   * its parent block's run, so the text on either side is translated each
   * in its own place rather than run together around it.
   */
  const reach = (element: Element) => {
    const parent = element.parentElement;
    if (element.tagName === "BR") {
      const run = parent && open.get(nearestBlock(parent));
      run?.parts.push(" ");
      run?.tokens.push(element);
    } else if (nearestBlock(element) === element) {
      if (breaksLine.has(element)) open.clear();
      else if (parent) open.delete(nearestBlock(parent));
    }
  };

  // A root inside a skipped element (a page can add text anywhere) has nothing to collect.
  for (let e = root instanceof Element ? root : root.parentElement; e; e = e.parentElement) if (skipped(e)) return [];
  if (root instanceof Text) {
    take(root);
  } else if (root instanceof Element) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node instanceof Element && skipped(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    // The tree is listed first, in one go, and the slow part (reading each element's style) is
    // spread out after: a page that changes its DOM during a break can't send the walk astray.
    const nodes: Node[] = [];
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
  for (const { element, nodes, originals, parts, tokens } of runs) {
    const text = parts.join("").replace(/\s+/g, " ").trim();
    if (!hasLetters(text)) continue;
    const format = formattingOf(element, tokens);
    // The text as read: a page that changed it during a break shows as a node whose data differs (see collectChanges).
    blocks.push({ element, nodes, originals, text, ...(format && { format }), added: [] });
  }
  return blocks;
}

const isSlot = (child: Gap | Slot): child is Slot => !Array.isArray(child);
const hasText = (slot: Slot): boolean =>
  slot.children.some((c) => (isSlot(c) ? hasText(c) : c.some((n) => n !== null)));

/**
 * Tidies a slot's tree, from the bottom up: a slot with no text becomes a
 * space, neighbouring gaps join, and a slot whose only content is one other
 * slot takes that slot's place (a link around a span is one tag, not two).
 */
function tidy(slot: Slot): void {
  const children: (Gap | Slot)[] = [];
  for (const child of slot.children) {
    if (isSlot(child)) tidy(child);
    const gap: Gap | undefined = !isSlot(child) ? child : hasText(child) ? undefined : [null];
    const last = children.at(-1);
    if (!gap) children.push(child);
    else if (last && !isSlot(last)) last.push(...gap);
    else children.push(gap);
  }
  const content = children.filter((c) => isSlot(c) || c.some((n) => n !== null));
  const [only] = content;
  if (content.length === 1 && only && isSlot(only)) {
    slot.inner = only.inner;
    if (only.kind === "a") slot.kind = "a";
    slot.children = only.children;
  } else {
    slot.children = children;
  }
}

/**
 * A block's formatting, from its text nodes and the spaces between them:
 * each inline element they sit in becomes a tagged slot. Undefined when the
 * block has none worth marking, or when its own text looks like tags. One
 * formatted element around all of the text needs no tag, but is kept as
 * where the translation goes, so a link stays a link.
 */
function formattingOf(element: Element, tokens: readonly Node[]): Format | undefined {
  // Most blocks have all their text directly in the block element: nothing to mark.
  if (tokens.every((t) => t.parentElement === element)) return undefined;
  const root: Slot = { outer: element, inner: element, kind: "b", children: [] };
  for (const token of tokens) {
    if (token instanceof Text && looksLikeTags(token.data)) return undefined;
    const path: Element[] = [];
    for (let e = token.parentElement; e && e !== element; e = e.parentElement) path.push(e);
    path.reverse();
    let slot = root;
    for (const e of path) {
      const last = slot.children.at(-1);
      if (last && isSlot(last) && last.outer === e) {
        slot = last;
      } else {
        const child: Slot = { outer: e, inner: e, kind: e.tagName === "A" ? "a" : "b", children: [] };
        slot.children.push(child);
        slot = child;
      }
    }
    const last = slot.children.at(-1);
    const gap = last && !isSlot(last) ? last : [];
    if (gap !== last) slot.children.push(gap);
    gap.push(token instanceof Text && token.data.trim() ? token : null);
  }
  tidy(root);
  // No tags, and no wrapper around all of the text (a link with a line break in it) to keep the translation in.
  if (!root.children.some(isSlot) && root.inner === element) return undefined;
  let next = 1;
  const serialize = (slot: Slot): string =>
    slot.children
      .map((c) => {
        if (!isSlot(c)) return c.map((n) => n?.data ?? " ").join("");
        const id = next++;
        return `${tag(c.kind, id)}${serialize(c)}${tag(c.kind, id, true)}`;
      })
      .join("");
  return { tagged: serialize(root).replace(/\s+/g, " ").trim(), root };
}

/** The whitespace a text starts and ends with, kept so the translation sits next to its neighbours as the original did. */
const edges = (text: string) => [text.match(/^\s*/)?.[0] ?? "", text.match(/\s*$/)?.[0] ?? ""] as const;

/**
 * Puts a translation in a block. A translation that kept the block's tags
 * (see core/tasks/tags.ts) goes into the same formatted elements: the text
 * between each pair of tags into the first text node there, with the others
 * emptied, so links keep working and bold text stays bold. Where a
 * translation has text with no node to hold it (between two links that had
 * none), a text node is added there.
 *
 * Without tags, a block with one text node gets the translation in that
 * node. A block with several (inline formatting whose tags the translation
 * lost) keeps them, emptied, and gets the translation in one new text node
 * placed directly in the block, before the first of them, outside any
 * formatting, so the whole block doesn't turn bold or into a link.
 */
export function setTranslation(block: Block, translation: string): void {
  for (const node of block.added) node.remove();
  block.added = [];
  const [lead] = edges(block.originals[0] ?? "");
  const [, trail] = edges(block.originals.at(-1) ?? "");
  // A tag left empty is one placeTags couldn't place: its element is emptied, as with plain text. Only placeTags leaves
  // one empty on purpose, since keepTags turns down a reply with an empty tag.
  const check = block.format ? checkTags(block.format.tagged, translation, { allowEmpty: true }) : undefined;
  // A page that moved or replaced an element in the block since it was collected gets the translation as plain text.
  block.formatted = check?.ok && block.format !== undefined && inPlace(block.format.root);
  if (block.format && check?.ok && block.formatted) {
    const writes = fill(block, block.format.root, check.tree);
    writes.forEach(([node, text], i) => {
      node.data = `${i === 0 ? lead : ""}${text}${i === writes.length - 1 ? trail : ""}`;
    });
    return;
  }
  // Only tags Nook sent are stripped: a block with none may show text that looks like tags itself.
  const text = `${lead}${block.format ? stripTags(translation) : translation}${trail}`;
  const [first] = block.nodes;
  if (block.nodes.length === 1 && first) {
    first.data = text;
    return;
  }
  for (const node of block.nodes) node.data = "";
  const added = document.createTextNode(text);
  let before: Node | null = first ?? null;
  while (before && before.parentNode !== block.element) before = before.parentNode;
  block.element.insertBefore(added, before);
  block.added.push(added);
}

/** Whether a slot's elements and text nodes are still where they were collected, so its translation can go in them. */
function inPlace(slot: Slot): boolean {
  return slot.children.every((child) =>
    isSlot(child)
      ? child.outer.parentNode === slot.inner && inPlace(child)
      : child.every((node) => node === null || slot.inner.contains(node)),
  );
}

/**
 * Matches a slot with its part of the translation, which checkTags found to
 * have the same tags in the same order, and lists what each text node gets,
 * in document order. Nodes it adds are put in the page at once, empty.
 */
function fill(block: Block, slot: Slot, translated: TagTree | TagNode): [Text, string][] {
  const gaps: Gap[] = [[]];
  const slots: Slot[] = [];
  for (const child of slot.children) {
    if (isSlot(child)) {
      slots.push(child);
      gaps.push([]);
    } else {
      gaps.at(-1)?.push(...child);
    }
  }
  const texts = [""];
  const tags: TagNode[] = [];
  for (const child of translated.children) {
    if (typeof child === "string") texts[texts.length - 1] += child;
    else {
      tags.push(child);
      texts.push("");
    }
  }
  const writes: [Text, string][] = [];
  // A tag left empty is one placeTags couldn't place: its words come after it, past any space the page has around its
  // element. Two rules keep that space from showing twice or at the start of the words: `spaced` says the page shows a
  // space before this gap with nothing since but empty tags, so the text needs none of its own; and a space right after
  // an empty element goes after the words instead (see below).
  const empty = tags.map((t) => !plainOf(t).trim());
  const addNode = (before: Node | null): Text => {
    const added = document.createTextNode("");
    slot.inner.insertBefore(added, before);
    block.added.push(added);
    return added;
  };
  let spaced = false;
  gaps.forEach((gap, i) => {
    let text = texts[i] ?? "";
    if (spaced) text = text.trimStart();
    const [first, ...rest] = gap.filter((n) => n !== null);
    // Whitespace the page has at a gap's edge (a node of spaces, such as a no-break space kept before a colon) stays in
    // the page, so the translation's own space next to it would make two. A new node goes after the gap's whitespace,
    // or before it in the last gap, which has no tag after it to go before.
    const before = gap[0] === null && (first !== undefined || slots[i] !== undefined);
    const after = gap.at(-1) === null && (first !== undefined || slots[i] === undefined);
    if (before) text = text.trimStart();
    if (after) text = text.trimEnd();
    // After an empty element, the page's space (a no-break space before a colon) would show before its words, at the
    // start of a line: they go in a node of their own before that space, which now ends them instead.
    const previous = slots[i - 1];
    const space = previous?.outer.nextSibling;
    if (empty[i - 1] && gap[0] === null && space?.textContent && !space.textContent.trim() && text.trim()) {
      writes.push(
        [addNode(space), text.trim()],
        ...[first, ...rest].filter((n) => n !== undefined).map((n): [Text, string] => [n, ""]),
      );
    } else if (first) {
      writes.push([first, text], ...rest.map((n): [Text, string] => [n, ""]));
    } else if (text.trim() || (text && gap.length === 0)) {
      // A space the page already has between two tags stays the page's; new text gets a node of its own.
      writes.push([addNode(slots[i]?.outer ?? space ?? null), text]);
    }
    const child = slots[i];
    const tagged = tags[i];
    if (child && tagged) writes.push(...fill(block, child, tagged));
    spaced = empty[i] === true && !text.trim() && (spaced || gap.includes(null));
  });
  return writes;
}

/**
 * Puts the original text back in the block's own nodes and removes the
 * nodes Nook added. `except` holds nodes the page has since rewritten
 * itself, whose text stays as the page wrote it, in the page.
 */
export function restoreOriginal(block: Block, except: ReadonlySet<Text> = new Set()): void {
  block.nodes.forEach((node, i) => {
    if (!except.has(node)) node.data = block.originals[i] ?? "";
  });
  for (const node of block.added) if (!except.has(node)) node.remove();
  block.added = [];
}
