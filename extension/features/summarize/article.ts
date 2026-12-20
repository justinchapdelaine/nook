// The text a page summary reads: the page's article, found by Mozilla's
// Readability (the code behind Firefox's Reader View) on a copy of the
// document, so menus, footers and ads stay out of it. A page with no article,
// such as a search results page, gives its main area's visible text instead.
import { isProbablyReaderable, Readability } from "@mozilla/readability";

export interface PageText {
  title: string;
  /** Paragraphs one to a line. */
  text: string;
}

/**
 * Lists of references and the marks that point to them: Wikipedia's (its
 * reference lists and "[1]" marks), and any page's that marks them up for
 * screen readers. On a long article they can be a third of its text, and
 * they say nothing a summary needs.
 */
const REFERENCES =
  '[role="doc-bibliography"], [role="doc-endnotes"], [role="doc-noteref"], .reflist, .mw-references-wrap, ol.references, sup.reference';

/** Elements that start a line of their own. */
const BLOCK =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TD|TH|TR|UL)$/;

/**
 * An element's text, with a line between blocks. For an element that isn't
 * laid out, such as one in a copy of the document, where innerText gives no
 * line breaks.
 */
export function textOf(root: Node): string {
  let text = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += (node.nodeValue ?? "").replace(/\s+/g, " ");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const { tagName } = node as Element;
    if (tagName === "BR") text += "\n";
    const block = BLOCK.test(tagName);
    if (block) text += "\n";
    for (const child of node.childNodes) walk(child);
    if (block) text += "\n";
  };
  walk(root);
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** The page's title and the text to summarize, "" when there is none. */
export function readPage(doc: Document = document): PageText {
  const title = doc.title.trim();
  if (isProbablyReaderable(doc)) {
    // Readability changes the document it reads, so it gets a copy. The serializer hands back the element itself.
    const copy = doc.cloneNode(true) as Document;
    for (const element of copy.querySelectorAll(REFERENCES)) element.remove();
    const article = new Readability(copy, { serializer: (node) => node }).parse();
    const text = article?.content ? textOf(article.content) : "";
    if (text) return { title: article?.title?.trim() || title, text };
  }
  // The visible text, with its line breaks: of the main area, or of the whole body when that is empty.
  // biome-ignore lint/performance/useDomNodeTextContent: the visible text, with its line breaks, is what is wanted here.
  const visible = (element: HTMLElement | null) => element?.innerText.trim() ?? "";
  return { title, text: visible(doc.querySelector("main, [role=main]")) || visible(doc.body) };
}
