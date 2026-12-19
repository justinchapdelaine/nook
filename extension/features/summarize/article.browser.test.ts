import { afterEach, expect, test } from "vitest";
import { readPage, textOf } from "./article";

afterEach(() => {
  document.body.innerHTML = "";
});

const paragraph = (n: number) =>
  `Paragraph ${n} of the article talks about the lighthouse keepers of the northern coast, their long winters, and the ships they guided home through fog and storm, year after year.`;

test("an article's text comes without its page's menus and footer, a paragraph a line", () => {
  document.body.innerHTML = `
    <nav><a href="/">Home</a> <a href="/news">News</a> <a href="/about">About us</a></nav>
    <article>
      <h1>Lighthouse keepers</h1>
      ${Array.from({ length: 8 }, (_, i) => `<p>${paragraph(i + 1)}</p>`).join("")}
    </article>
    <footer>Copyright and cookie settings</footer>`;
  const { text } = readPage();
  expect(text).toContain(`${paragraph(1)}\n${paragraph(2)}`);
  expect(text).not.toContain("About us");
  expect(text).not.toContain("cookie");
  // The page itself is left as it was.
  expect(document.querySelector("nav")).not.toBeNull();
});

test("an article's reference lists and reference marks are left out", () => {
  document.body.innerHTML = `
    <article>
      <h1>Lighthouse keepers</h1>
      ${Array.from({ length: 8 }, (_, i) => `<p>${paragraph(i + 1)}<sup class="reference">[${i + 1}]</sup></p>`).join("")}
      <div class="reflist"><ol class="references"><li>Smith, J. (1901). Northern lights. Harbour Press.</li></ol></div>
      <section role="doc-endnotes"><p>Note: the keepers' logs are kept in the archive.</p></section>
    </article>`;
  const { text } = readPage();
  expect(text).toContain(paragraph(1));
  expect(text).not.toContain("[1]");
  expect(text).not.toContain("Harbour Press");
  expect(text).not.toContain("archive");
  // The page itself is left as it was.
  expect(document.querySelector(".reflist")).not.toBeNull();
});

test("a page with no article gives its main area's visible text", () => {
  document.body.innerHTML = `<nav>Menu</nav><main><h2>Results</h2><p>First result</p><p hidden>Hidden</p></main>`;
  expect(readPage().text).toBe("Results\n\nFirst result");
});

test("text of an element not laid out keeps a line between blocks and line breaks", () => {
  const copy = document.implementation.createHTMLDocument("");
  copy.body.innerHTML = "<div><p>One <b>bold</b>\n  word</p><ul><li>Two</li><li>Three<br>Four</li></ul></div>";
  expect(textOf(copy.body)).toBe("One bold word\nTwo\nThree\nFour");
});

test("an empty main area gives the body's visible text instead", () => {
  document.body.innerHTML = `<div role="main"></div><div>The listing</div>`;
  expect(readPage().text).toBe("The listing");
});
