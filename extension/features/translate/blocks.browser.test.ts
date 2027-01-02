import { beforeEach, describe, expect, test } from "vitest";
import { APART } from "../../core/tasks/tags";
import type { Block } from "./blocks";
import { collectBlocks, collectBlocksPaced } from "./blocks";

beforeEach(() => {
  document.body.innerHTML = "";
});

const page = (html: string) => {
  document.body.innerHTML = html;
  return collectBlocks(document.body);
};

/** A block's text to translate, with "\n" between its lines. */
const sourceOf = (block: Block) => block.lines.map((line) => line.source).join("\n");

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

  test("whitespace between formatting counts as a space in the text sent, and a line break ends a line", () => {
    const [formatted, lines] = page(
      `<p>Le chat est <b>très</b> <a href="#">fatigué</a>.</p><p>Ligne un<br>Ligne deux</p>`,
    );
    expect(formatted?.text).toBe("Le chat est très fatigué.");
    expect(formatted?.nodes).toHaveLength(4);
    expect(lines?.text).toBe("Ligne un Ligne deux");
    expect(lines?.lines.map((l) => l.source)).toEqual(["Ligne un", "Ligne deux"]);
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

describe("formatting", () => {
  test("links and other formatting are marked with numbered tags, nested as in the page", () => {
    const [block] = page(`<p>Lire <a href="#">le guide <b>complet</b></a> et <em>ceci</em>.</p>`);
    expect(sourceOf(block as Block)).toBe("Lire <a1>le guide <b2>complet</b2></a1> et <b3>ceci</b3>.");
    expect(block?.text).toBe("Lire le guide complet et ceci.");
  });

  test("a block with one formatted element around all its text, or no formatting, has no tags", () => {
    const blocks = page(`<li><a href="#"><span>Accueil</span></a></li><p>Un <b>deux</b> trois</p><p>Simple</p>`);
    expect(blocks.map(sourceOf)).toEqual(["Accueil", "Un <b1>deux</b1> trois", "Simple"]);
  });

  test("an element only wrapping another is one tag, a link if either is one", () => {
    const [block] = page(`<p>Voir <span><a href="#">ici</a></span> et <b> <i>là</i> </b></p>`);
    expect(sourceOf(block as Block)).toBe("Voir <a1>ici</a1> et <b2>là</b2>");
  });

  test("a span that looks like the text around it gets no tag, unless it is styled, has a tooltip or holds a link", () => {
    const blocks = page(`
      <p>Il gagne l<span>'</span><b>élection</b> de <span class="nowrap">10 années</span>.</p>
      <p>Un <span style="color: red">mot</span>, un <span title="Note">terme</span>, <span>voir <a href="#">ici</a></span></p>
      <p><a href="#"><span>Louis</span> <span>XVI</span></a> règne</p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "Il gagne l'<b1>élection</b1> de 10 années.",
      "Un <b1>mot</b1>, un <b2>terme</b2>, <b3>voir <a4>ici</a4></b3>",
      "<a1>Louis <b2>XVI</b2></a1> règne",
    ]);
  });

  test("a span that holds a number alone, or is set apart by a gap or an icon, keeps its tag", () => {
    const blocks = page(`
      <style>.icon::before { content: "" }</style>
      <p><span>10</span> personnes</p>
      <p><span>Jean</span><span style="margin-left: 9px">Dupont</span><span style="padding-left: 9px">2 h</span></p>
      <p><span class="icon">Lire</span> ici</p>
      <p>un <span data-tooltip="Note">mot</span> <span onclick="">ici</span></p>
      <p style="opacity: 0.5">l<span>'</span>été <span style="opacity: 0.5">pâle</span></p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "<b1>10</b1> personnes",
      "Jean<b1>Dupont</b1><b2>2 h</b2>",
      "<b1>Lire</b1> ici",
      "un <b1>mot</b1> <b2>ici</b2>",
      "l'été <b1>pâle</b1>",
    ]);
  });

  test("the parts of an ordinal get no tag of their own, so the model reads one word", () => {
    const blocks = page(`
      <style>.caps { font-variant: small-caps }</style>
      <p>au <a href="#"><abbr title="21"><span class="caps">XXI</span><sup>e</sup></abbr> siècle <abbr>av. J.-C.</abbr></a> ici</p>
      <p>le <abbr>2<sup>e</sup></abbr>&nbsp;prix, le 3<sup>e</sup> jour, 1<sup>er</sup> mai, <b>I<sup>re</sup> République</b>, the 2<sup>nd</sup></p>
      <p>Le <b>XXI</b><span style="vertical-align: super">e</span> siècle</p>
      <p>the 1,000<sup>th</sup> visitor, $900 2<sup>nd</sup> floor, the 4<sup style="background: #fff"><u>th</u></sup></p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "au <a1><b2>XXIe</b2> siècle <b3>av. J.-C.</b3></a1> ici",
      "le <b1>2e</b1> prix, le 3e jour, 1er mai, <b2>Ire République</b2>, the 2nd",
      "Le XXIe siècle",
      "the 1,000th visitor, $900 2nd floor, the 4th",
    ]);
  });

  test("formatting that only looks like an ordinal's keeps its tag", () => {
    const blocks = page(`
      <p>Soit 2<sup>n</sup> et 5 km<sup>2</sup> et Nippur<sup>18</sup></p>
      <p>La vitesse V<sub>e</sub> et la charge 2<i>e</i></p>
      <p>Selon M<sup>e</sup> Dupont ou MAXI<sup>e</sup>, $45<sup>e</sup>, 12.5<sup>e</sup></p>
      <p>en 199<sup><a href="#">e</a></sup> ou <a href="#">XXI</a><sup>e</sup></p>
      <p>Le <b>roi du XVII</b><sup>e</sup> siècle</p>
      <p>au <span style="background: navy; padding: 2px">XX</span><sup>e</sup> siècle</p>
      <p>e.g. 2<sup>e</sup>, in 1990<sup>e</sup> the price was $1 234<sup>e</sup> or so</p>
      <p>the 2<sup><i style="padding: 0 9px"><b>nd</b></i></sup> floor, the 4<sup><i title="Fourth"><b>th</b></i></sup></p>
      <p>You are <span>3</span><sup>rd</sup> or <b title="20">XX</b><sup>th</sup></p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "Soit 2<b1>n</b1> et 5 km<b2>2</b2> et Nippur<b3>18</b3>",
      "La vitesse V<b1>e</b1> et la charge 2<b2>e</b2>",
      "Selon M<b1>e</b1> Dupont ou MAXI<b2>e</b2>, $45<b3>e</b3>, 12.5<b4>e</b4>",
      "en 199<a1>e</a1> ou <a2>XXI</a2><b3>e</b3>",
      "Le <b1>roi du XVII</b1><b2>e</b2> siècle",
      "au <b1>XX</b1><b2>e</b2> siècle",
      "e.g. 2<b1>e</b1>, in 1990<b2>e</b2> the price was $1 234<b3>e</b3> or so",
      "the 2<b1>nd</b1> floor, the 4<b2>th</b2>",
      "You are <b1>3</b1><b2>rd</b2> or <b3>XX</b3><b4>th</b4>",
    ]);
  });

  test("an ordinal whose parts can't both join the text around them keeps both tags", () => {
    const blocks = page(`
      <p>Le <b>XXI</b><sup>e</sup><code>x</code> siècle</p>
      <p>Le <b>XXI</b> <sup>e</sup></p>
      <p>du <b>XX</b><sup>e</sup> <b>XXI</b><sup>e</sup> siècle</p>
      <p>Le <span>premier</span> <b>XXI</b><sup>e</sup> siècle</p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "Le <b1>XXI</b1><b2>e</b2> siècle",
      "Le <b1>XXI</b1> <b2>e</b2>",
      "du XXe <b1>XXI</b1><b2>e</b2> siècle",
      "Le premier <b1>XXI</b1><b2>e</b2> siècle",
    ]);
  });

  test("links that aren't next to each other in the page are told apart from links with a space between", () => {
    const link = (text: string) => `<a href="#">${text}</a>`;
    const blocks = page(`
      <p>un ${link("chat")} ${link("noir")}<br>${link("petit")}</p>
      <p>un ${link("chat<br>")} ${link("noir")}</p>
      <p>un ${link("chat")} <code>ls</code> ${link("noir")}</p>
      <p>un ${link("chat")}<sup>${link("[note 1]")}</sup> ${link("noir")}</p>
      <p>un <span>${link("chat")}</span><!-- --> <span>${link("n<span>'</span>est")}</span></p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "un <a1>chat</a1> <a2>noir</a2>\n<a3>petit</a3>",
      "un <a1>chat</a1>\n<a2>noir</a2>",
      `un <a1>chat</a1>${APART}<a2>noir</a2>`,
      `un <a1>chat</a1><a2>[note 1]</a2>${APART}<a3>noir</a3>`,
      // Comments and wrappers that change nothing don't count.
      "un <a1>chat</a1> <a2>n'est</a2>",
    ]);
  });

  test("formatting with no text of its own is left out, and text that looks like tags isn't marked", () => {
    const [icons, markup] = page(`<p>Un <i></i><b>deux</b> <img alt=""> trois</p><p>Tapez <b>&lt;b1&gt;</b> ici</p>`);
    expect(sourceOf(icons as Block)).toBe("Un <b1>deux</b1> trois");
    expect(sourceOf(markup as Block)).toBe("Tapez <b1> ici");
  });

  test("code or a picture between two links doesn't change what is sent", () => {
    const [block] = page(`<p>Le <a href="#">roi</a><img alt=""><a href="#">Sargon</a> et<code>x</code> lui</p>`);
    expect(block?.lines[0]?.source).toBe("Le <a1>roi</a1><a2>Sargon</a2> et lui");
  });

  test("a picture on a line of its own still ends the text before it", () => {
    const blocks = page(`<div>Texte avant <img alt="" style="display: block"> texte après</div>`);
    expect(blocks.map((b) => b.text)).toEqual(["Texte avant", "texte après"]);
  });

  test("a formatted block with page text that looks like a tag in any spelling is sent as it is", () => {
    const [block] = page(`<p>Press <b>Ctrl</b> then type <A1></p>`.replace("<A1>", "&lt;A1&gt;"));
    expect(block?.lines[0]?.format).toBeUndefined();
  });
});

describe("lines", () => {
  const PRE = `style="white-space: pre-line"`;

  test("newlines the page shows, and <br>, end a line; others, and a <br> it hides, are spaces", () => {
    const blocks = page(`
      <p ${PRE}>・Licence\n　∟PNG\n\nFin</p>
      <p style="white-space: pre-wrap">Un\ndeux</p>
      <p>Un\ndeux<br>trois<br><br>quatre</p>
      <p>Un<br style="display: none">deux</p>`);
    expect(blocks.map((b) => b.lines.map((l) => [l.source, l.apart]))).toEqual([
      [
        ["・Licence", false],
        ["∟PNG", false],
        ["Fin", true],
      ],
      [
        ["Un", false],
        ["deux", false],
      ],
      [
        ["Un deux", false],
        ["trois", false],
        ["quatre", true],
      ],
      [["Un deux", false]],
    ]);
  });
});
