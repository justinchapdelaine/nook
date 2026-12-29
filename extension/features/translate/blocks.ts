// The page's text, as blocks: a paragraph, heading, list item, cell or any
// other element that lays out as a block, with the text nodes that belong to
// it directly (not those of a block inside it). Translation swaps the text
// of those same nodes and Show original swaps it back, so the page's
// elements, listeners and state are never rebuilt. Model output only ever
// goes into text nodes.
import type { TagKind, TagNode, TagTree } from "../../core/tasks/tags";
import { APART, checkTags, edges, hasLetters, looksLikeTags, plainOf, stripTags, wrap } from "../../core/tasks/tags";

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

/**
 * The text to translate for a block: with its formatting marked by tags,
 * when it has any. A space in it may be APART, which translateBlock sends as
 * a plain one; the text must be flattened before it is shown.
 */
export const sourceOf = (block: Block) => block.format?.tagged ?? block.text;

/**
 * A block's inline formatting: its text with tags (see core/tasks/tags.ts)
 * around each link or formatted element, and where each tag's text goes.
 */
interface Format {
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
  /** Whether all of its elements look like the text around them (see looksPlain). */
  plain: boolean;
  /** In order: gaps of text nodes between its tags (" " for a space or line break), and the slots inside it. */
  children: (Gap | Slot)[];
}
type Gap = (Text | " ")[];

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
  if (
    element
      .getAttributeNames()
      .some((name) => /^(title|role|tabindex|aria-.+|on.+|data-.*(tooltip|toggle).*)$/.test(name))
  )
    return false;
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
  /** Spans that look like the text around them (see looksPlain). */
  const plain = new Set<Element>();
  /** Elements whose own text has no size, such as brackets around a footnote number that only show when copied. */
  const unseen = new Set<Element>();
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
    if (unseen.has(parent)) return;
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
    const format = formattingOf(element, tokens, plain);
    // The text as read: a page that changed it during a break shows as a node whose data differs (see collectChanges).
    blocks.push({ element, nodes, originals, text, ...(format && { format }), added: [] });
  }
  return blocks;
}

const isSlot = (child: Gap | Slot): child is Slot => !Array.isArray(child);
const isText = (node: Gap[number]) => node instanceof Text;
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
const SPLITS = new Set(["BR", "IMG", "SUP", "SUB"]);

/**
 * Whether two slots are links set apart in the page, so they can't be one
 * phrase (see joinLinks): on separate lines, on either side of code or a
 * picture, or one of them in a superscript, as a footnote is. Comments and
 * elements that only wrap or space the links don't count.
 */
function areApart(a: Gap | Slot | undefined, b: Gap | Slot | undefined): boolean {
  if (!a || !b || !isSlot(a) || !isSlot(b) || a.kind !== "a" || b.kind !== "a") return false;
  const splits = (element: Element) => SPLITS.has(element.tagName) || skipped(element);
  for (let node: Node | null = a.outer; node; node = node === b.outer ? null : node.nextSibling)
    if (node instanceof Element && [node, ...node.querySelectorAll("*")].some(splits)) return true;
  return false;
}

/**
 * The same children, with each plain slot (see looksPlain) that holds only a
 * text node made part of the gaps next to it. The translation of a gap goes
 * in one of its nodes, so a slot joins only text it touches in the page: a
 * space, a line break, code or a picture in between would end up on the
 * wrong side of the words.
 */
function joinPlain(parent: Element, children: readonly (Gap | Slot)[]): (Gap | Slot)[] {
  const touch = (a: Text | undefined, b: Text | undefined) =>
    !a || !b || childHolding(parent, a)?.nextSibling === childHolding(parent, b);
  const gapOf = (child: Gap | Slot | undefined) => (child && !isSlot(child) ? child : undefined);
  const joined: (Gap | Slot)[] = [];
  children.forEach((child, i) => {
    const gap = isSlot(child) && child.plain && onlyText(child.outer) ? gapOf(child.children[0]) : undefined;
    const text = gap?.find(isText);
    const joins =
      touch(gapOf(joined.at(-1))?.findLast(isText), text) && touch(text, gapOf(children[i + 1])?.find(isText));
    append(joined, gap && joins ? gap : child);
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
function tidy(slot: Slot): void {
  for (const child of slot.children) if (isSlot(child)) tidy(child);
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
    slot.children = joinPlain(slot.inner, children);
  }
}

/**
 * A block's formatting, from its text nodes and the spaces between them:
 * each inline element they sit in becomes a tagged slot. Undefined when the
 * block has none worth marking, or when its own text looks like tags. One
 * formatted element around all of the text needs no tag, but is kept as
 * where the translation goes, so a link stays a link.
 */
function formattingOf(element: Element, tokens: readonly Node[], plain: ReadonlySet<Element>): Format | undefined {
  // Most blocks have all their text directly in the block element: nothing to mark.
  if (tokens.every((t) => t.parentElement === element)) return undefined;
  const root: Slot = { outer: element, inner: element, kind: "b", plain: false, children: [] };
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
    append(slot.children, [token instanceof Text && token.data.trim() ? token : " "]);
  }
  tidy(root);
  // No tags, and no wrapper around all of the text (a link with a line break in it) to keep the translation in.
  if (!root.children.some(isSlot) && root.inner === element) return undefined;
  let next = 1;
  const serialize = (slot: Slot): string =>
    slot.children
      .map((c, i) => {
        if (!isSlot(c) && !c.some(isText) && areApart(slot.children[i - 1], slot.children[i + 1])) return APART;
        if (!isSlot(c)) return c.map((n) => (typeof n === "string" ? n : n.data)).join("");
        const id = next++;
        return wrap({ kind: c.kind, id }, serialize(c));
      })
      .join("");
  const tagged = serialize(root).replace(/\s+/g, (space) => (space.includes(APART) ? APART : " "));
  return { tagged: tagged.trim(), root };
}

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
  block.element.insertBefore(added, childHolding(block.element, first));
  block.added.push(added);
}

/** Whether a slot's elements and text nodes are still where they were collected, so its translation can go in them. */
function inPlace(slot: Slot): boolean {
  return slot.children.every((child) =>
    isSlot(child)
      ? child.outer.parentNode === slot.inner && inPlace(child)
      : child.every((node) => typeof node === "string" || slot.inner.contains(node)),
  );
}

/** The child of `parent` that is `node` or holds it, or null when none does. */
function childHolding(parent: Node, node: Node | undefined): Node | null {
  let child: Node | null = node ?? null;
  while (child && child.parentNode !== parent) child = child.parentNode;
  return child;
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
    const nodes = gap.filter(isText);
    // Text for several nodes goes in one directly in the slot, not in a plain span among them (see looksPlain): one that
    // keeps its few words on one line would then hold them all. With none, a node is added before them.
    let first = nodes.length > 1 ? nodes.find((n) => n.parentNode === slot.inner) : nodes[0];
    if (!first && nodes[0]) {
      first = addNode(childHolding(slot.inner, nodes[0]));
      nodes.unshift(first);
    }
    // Whitespace the page has at a gap's edge (a node of spaces, such as a no-break space kept before a colon) stays in
    // the page, so the translation's own space next to it would make two. A new node goes after the gap's whitespace,
    // or before it in the last gap, which has no tag after it to go before.
    const before = typeof gap[0] === "string" && (first !== undefined || slots[i] !== undefined);
    const after = typeof gap.at(-1) === "string" && (first !== undefined || slots[i] === undefined);
    if (before) text = text.trimStart();
    if (after) text = text.trimEnd();
    // After an empty element, the page's space (a no-break space before a colon) would show before its words, at the
    // start of a line: they go in a node of their own before that space, which now ends them instead.
    const previous = slots[i - 1];
    const space = previous?.outer.nextSibling;
    if (empty[i - 1] && typeof gap[0] === "string" && space?.textContent && !space.textContent.trim() && text.trim()) {
      writes.push([addNode(space), text.trim()], ...nodes.map((n): [Text, string] => [n, ""]));
    } else if (first) {
      writes.push(...nodes.map((n): [Text, string] => [n, n === first ? text : ""]));
    } else if (text.trim() || (text && gap.length === 0)) {
      // A space the page already has between two tags stays the page's; new text gets a node of its own.
      writes.push([addNode(slots[i]?.outer ?? space ?? null), text]);
    }
    const child = slots[i];
    const tagged = tags[i];
    if (child && tagged) writes.push(...fill(block, child, tagged));
    spaced = empty[i] === true && !text.trim() && (spaced || !gap.every(isText));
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
