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
 */
export function collectBlocks(root: Node, include: (node: Text) => boolean = () => true): Block[] {
  const blockOf = new Map<Element, Element>();
  const nearestBlock = (element: Element): Element => {
    const known = blockOf.get(element);
    if (known) return known;
    const parent = element.parentElement;
    const inline =
      parent && element !== document.body && INLINE.has(getComputedStyle(element).display) && !ownText(element);
    const block = inline ? nearestBlock(parent) : element;
    blockOf.set(element, block);
    return block;
  };

  const byElement = new Map<Element, Text[]>();
  const take = (node: Text) => {
    const parent = node.parentElement;
    if (!parent || !node.data.trim() || !include(node)) return;
    const block = nearestBlock(parent);
    const nodes = byElement.get(block);
    if (nodes) nodes.push(node);
    else byElement.set(block, [node]);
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
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node instanceof Text) take(node);
  }

  const blocks: Block[] = [];
  for (const [element, nodes] of byElement) {
    const originals = nodes.map((n) => n.data);
    const text = originals.join("").replace(/\s+/g, " ").trim();
    if (hasLetters(text)) blocks.push({ element, nodes, originals, text });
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
 * Nook added. `except` is a node the page has since rewritten itself, which
 * keeps the page's text.
 */
export function restoreOriginal(block: Block, except?: Text): void {
  block.nodes.forEach((node, i) => {
    if (node !== except) node.data = block.originals[i] ?? "";
  });
  block.added?.remove();
  block.added = undefined;
}
