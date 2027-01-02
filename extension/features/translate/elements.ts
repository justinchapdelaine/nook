// Questions about the page's elements: whether an element's text is left
// out, whether it starts a text of its own, how it looks, and where a node
// sits in it. The other files here ask them as they read and write the page.
import { hasLetters } from "../../core/tasks/text";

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
export const NOT_SHOWN = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

export function skipped(element: Element): boolean {
  if (SKIP.has(element.tagName) || element.getAttribute("translate")?.toLowerCase() === "no") return true;
  if (element.classList.contains("notranslate")) return true;
  return element instanceof HTMLElement && element.isContentEditable;
}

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
export const ownText = (element: Element) =>
  element.tagName === "LI" || separator(element, "::before") || separator(element, "::after");

/** What makes a span's text look different from the text around it, or does something of its own when pointed at. */
export const LOOK = [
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
export function isDrawn(parent: Element, block: Element): boolean {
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
export const isWide = (space: string, keepsSpaces: boolean) =>
  /\u00a0\s*\u00a0/.test(space) || (keepsSpaces && /\s\s|\t/.test(space));

/** Whether an element has a tooltip, role, focus or action of its own. */
export const hasOwnUse = (element: Element) =>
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
export function looksPlain(element: Element, style: CSSStyleDeclaration, around: readonly string[]): boolean {
  if (hasOwnUse(element)) return false;
  const numberAlone = (text: string) => /\p{N}/u.test(text) && !hasLetters(text);
  return (
    LOOK.every((name, i) => style.getPropertyValue(name) === around[i]) &&
    Object.entries(OWN_LOOK).every(([name, none]) => style.getPropertyValue(name) === none) &&
    !numberAlone(element.textContent) &&
    ["::before", "::after"].every((pseudo) => /^(none|normal)$/.test(getComputedStyle(element, pseudo).content))
  );
}

/** The child of `parent` that is `node` or holds it, or null when none does. */
export function childHolding(parent: Node, node: Node | undefined): Node | null {
  let child: Node | null = node ?? null;
  while (child && child.parentNode !== parent) child = child.parentNode;
  return child;
}
