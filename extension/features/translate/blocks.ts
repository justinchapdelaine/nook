// The page's text, as blocks: a paragraph, heading, list item, cell or any
// other element that lays out as a block, with the text nodes that belong to
// it directly (not those of a block inside it). Translation swaps the text
// of those same nodes and Show original swaps it back, so the page's
// elements, listeners and state are never rebuilt. Model output only ever
// goes into text nodes.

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
  /** The text to translate: the nodes' text with whitespace collapsed. */
  text: string;
  /** The node Nook added when the block has more than one (see setTranslation). */
  added?: Text;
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

/** Nodes the walk visits between breaks, so a long page doesn't hold the main thread in one task. */
const NODES_PER_STEP = 500;

/** collectBlocks for a whole page: the same blocks, with the walk giving way to the page's own work as it goes. */
export async function collectBlocksPaced(root: Node): Promise<Block[]> {
  const steps = walk(root, () => true);
  let step = steps.next();
  while (!step.done) {
    await scheduler.yield();
    step = steps.next();
  }
  return step.value;
}

/** The walk behind collectBlocks, pausing (a bare yield) every NODES_PER_STEP nodes. */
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
    /** The text of the nodes, with a space where whitespace or a line break came between them. */
    parts: string[];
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
      return;
    }
    if (!run) {
      run = { element, nodes: [], parts: [] };
      runs.push(run);
      open.set(element, run);
    }
    run.nodes.push(node);
    run.parts.push(node.data);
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
      if (parent) open.get(nearestBlock(parent))?.parts.push(" ");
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
    for (const [i, node] of nodes.entries()) {
      if (i > 0 && i % NODES_PER_STEP === 0) yield;
      if (node instanceof Text) take(node);
      else if (node instanceof Element) reach(node);
    }
  }

  const blocks: Block[] = [];
  for (const { element, nodes, parts } of runs) {
    const text = parts.join("").replace(/\s+/g, " ").trim();
    if (hasLetters(text)) blocks.push({ element, nodes, originals: nodes.map((n) => n.data), text });
  }
  return blocks;
}

/** The whitespace a text starts and ends with, kept so the translation sits next to its neighbours as the original did. */
const edges = (text: string) => [text.match(/^\s*/)?.[0] ?? "", text.match(/\s*$/)?.[0] ?? ""] as const;

/**
 * Puts a translation in a block. A block with one text node gets it in
 * that node. A block with several (inline formatting such as bold or a
 * link) keeps them, emptied, and gets the translation in one new text node
 * placed directly in the block, before the first of them, outside any
 * formatting, so the whole block doesn't turn bold or into a link.
 */
export function setTranslation(block: Block, translation: string): void {
  const [lead] = edges(block.originals[0] ?? "");
  const [, trail] = edges(block.originals.at(-1) ?? "");
  const text = `${lead}${translation}${trail}`;
  const [first] = block.nodes;
  if (block.nodes.length === 1 && first) {
    first.data = text;
    return;
  }
  for (const node of block.nodes) node.data = "";
  if (block.added) {
    block.added.data = text;
  } else {
    block.added = document.createTextNode(text);
    let before: Node | null = first ?? null;
    while (before && before.parentNode !== block.element) before = before.parentNode;
    block.element.insertBefore(block.added, before);
  }
}

/**
 * Puts the original text back in the block's own nodes and removes any node
 * Nook added. `except` holds nodes the page has since rewritten itself,
 * whose text stays as the page wrote it.
 */
export function restoreOriginal(block: Block, except: ReadonlySet<Text> = new Set()): void {
  block.nodes.forEach((node, i) => {
    if (!except.has(node)) node.data = block.originals[i] ?? "";
  });
  block.added?.remove();
  block.added = undefined;
}
