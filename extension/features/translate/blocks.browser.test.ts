import { beforeEach, describe, expect, test } from "vitest";
import type { Block } from "./blocks";
import { collectBlocks, collectBlocksPaced, restoreOriginal, setTranslation } from "./blocks";

beforeEach(() => {
  document.body.innerHTML = "";
});

const page = (html: string) => {
  document.body.innerHTML = html;
  return collectBlocks(document.body);
};

describe("collectBlocks", () => {
  test("finds paragraphs, headings, list items and cells, each with its own text", () => {
    const blocks = page(`
      <h1>Titre</h1>
      <p>Un  paragraphe
        sur deux lignes</p>
      <ul><li>Premier</li><li>Second</li></ul>
      <table><tr><td>Cellule</td></tr></table>`);
    expect(blocks.map((b) => [b.element.tagName, b.text])).toEqual([
      ["H1", "Titre"],
      ["P", "Un paragraphe sur deux lignes"],
      ["LI", "Premier"],
      ["LI", "Second"],
      ["TD", "Cellule"],
    ]);
  });

  test("keeps inline formatting in its block, and a block inside another separate", () => {
    const [outer, inner] = page(`<div>Avant <b>gras</b> et <a href="#">lien</a>.<p>Dedans</p></div>`);
    expect(outer?.text).toBe("Avant gras et lien.");
    expect(outer?.nodes).toHaveLength(5);
    expect(inner?.text).toBe("Dedans");
  });

  test("a list laid out on one line, with separators drawn by CSS, keeps each item and dated group apart", () => {
    const blocks = page(`
      <style>
        .row, .row li { display: inline; }
        .row li:not(:last-child)::after { content: " · "; }
        time::after { content: " : "; }
        .icon::after { content: "\\e001"; }
        .clear::after { content: ""; }
      </style>
      <div><b>En cours</b> : <ul class="row"><li>Guerre civile</li><li><a href="#">Coupe</a> du monde</li></ul></div>
      <div><ul class="row"><li><time>28 novembre</time><ul class="row"><li>Jean Dupont</li></ul></li></ul></div>
      <p>Un <a class="icon" href="#">lien</a> et <span class="clear">fin</span>.</p>`);
    expect(blocks.map((b) => [b.element.tagName, b.text])).toEqual([
      ["DIV", "En cours :"],
      ["LI", "Guerre civile"],
      ["LI", "Coupe du monde"],
      ["TIME", "28 novembre"],
      ["LI", "Jean Dupont"],
      ["P", "Un lien et fin."],
    ]);
  });

  test("whitespace between formatting, and line breaks, count as spaces in the text sent", () => {
    const [formatted, lines] = page(
      `<p>Le chat est <b>très</b> <a href="#">fatigué</a>.</p><p>Ligne un<br>Ligne deux</p>`,
    );
    expect(formatted?.text).toBe("Le chat est très fatigué.");
    expect(formatted?.nodes).toHaveLength(4);
    expect(lines?.text).toBe("Ligne un Ligne deux");
  });

  test("text on either side of a block inside it makes two blocks, and so does an inline-block within a line", () => {
    const blocks = page(`
      <div>Avant<p>Dedans</p>Après</div>
      <p>Un <span style="display: inline-block">badge</span> au milieu</p>`);
    expect(blocks.map((b) => [b.element.tagName, b.text])).toEqual([
      ["DIV", "Avant"],
      ["P", "Dedans"],
      ["DIV", "Après"],
      ["P", "Un"],
      ["SPAN", "badge"],
      ["P", "au milieu"],
    ]);
  });

  test("skips code, form fields, editable areas, translate=no and text without letters", () => {
    const blocks = page(`
      <pre>code</pre><p><code>x = 1</code></p><textarea>champ</textarea>
      <div contenteditable>édition</div><p translate="no">Nom</p><p translate="NO">Nom</p><p class="notranslate">Nom</p>
      <p>12 345 — 67</p><script>var a = "b";</script><p>Gardé</p>`);
    expect(blocks.map((b) => b.text)).toEqual(["Gardé"]);
  });

  test("a text node on its own is collected with its block, unless inside skipped text", () => {
    document.body.innerHTML = "<p>Un <b>mot</b></p><code>texte</code>";
    const bold = document.querySelector("b")?.firstChild as Text;
    expect(collectBlocks(bold).map((b) => [b.element.tagName, b.text])).toEqual([["P", "mot"]]);
    expect(collectBlocks(document.querySelector("code")?.firstChild as Text)).toEqual([]);
  });

  test("leaves out text nodes the filter refuses", () => {
    document.body.innerHTML = "<p>Un</p><p>Deux</p>";
    const first = document.querySelector("p")?.firstChild;
    expect(collectBlocks(document.body, (node) => node !== first).map((b) => b.text)).toEqual(["Deux"]);
  });

  test("the paced walk finds the same blocks over many steps, even when the page changes during it", async () => {
    document.body.innerHTML = Array.from({ length: 600 }, (_, i) => `<p>Ligne <b>${i}</b> ici</p>`).join("");
    const expected = collectBlocks(document.body).map((b) => b.text);
    const paced = collectBlocksPaced(document.body);
    document.body.firstElementChild?.remove();
    const blocks = await paced;
    expect(blocks.map((b) => b.text)).toEqual(expected);
    expect(blocks[0]?.element.isConnected).toBe(false);
  });
});

describe("setTranslation and restoreOriginal", () => {
  test("a block with one text node changes that node, keeping the whitespace around it", () => {
    const [block] = page("<p> Bonjour </p>");
    const node = block?.nodes[0];
    setTranslation(block as Block, "Hello");
    expect(document.body.innerHTML).toBe("<p> Hello </p>");
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe("<p> Bonjour </p>");
    expect(document.querySelector("p")?.firstChild).toBe(node);
  });

  test("a block with formatting gets one new text node outside the formatting, and is put back exactly", () => {
    const html = `<p>Le chat est <b>très</b> <a href="#">fatigué</a>.</p>`;
    const [block] = page(html);
    const bold = document.querySelector("b");
    setTranslation(block as Block, "The cat is very tired.");
    expect(document.body.innerHTML).toBe(`<p>The cat is very tired.<b></b> <a href="#"></a></p>`);
    // Translating again reuses the added node.
    setTranslation(block as Block, "The cat is tired.");
    expect(document.body.innerHTML).toBe(`<p>The cat is tired.<b></b> <a href="#"></a></p>`);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
    expect(document.querySelector("b")).toBe(bold);
  });

  test("restoring can leave a node the page rewrote with the page's text", () => {
    const [block] = page("<p>Un <b>deux</b></p>");
    setTranslation(block as Block, "One two");
    const bold = document.querySelector("b")?.firstChild as Text;
    bold.data = "trois";
    restoreOriginal(block as Block, new Set([bold]));
    expect(document.body.innerHTML).toBe("<p>Un <b>trois</b></p>");
  });
});
