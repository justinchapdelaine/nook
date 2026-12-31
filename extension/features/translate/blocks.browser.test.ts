import { beforeEach, describe, expect, test } from "vitest";
import { APART, stripTags } from "../../core/tasks/tags";
import type { Block } from "./blocks";
import { collectBlocks, collectBlocksPaced, restoreOriginal, setTranslation as setLines } from "./blocks";

beforeEach(() => {
  document.body.innerHTML = "";
});

const page = (html: string) => {
  document.body.innerHTML = html;
  return collectBlocks(document.body);
};

/** A block's text to translate and its translation, with "\n" between its lines. */
const sourceOf = (block: Block) => block.lines.map((line) => line.source).join("\n");
const setTranslation = (block: Block, translation: string) => setLines(block, translation.split("\n"));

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

  test("a plain span keeps its tag when a line break, a space or code comes between it and the next words", () => {
    const html = `<p><span>Première ligne</span><br><span>Deuxième ligne</span></p>`;
    const blocks = page(`${html}<p><span>Tapez </span><code>ls</code> pour lister</p>
      <p><span>Ligne un<br></span><span>ligne deux</span></p><p><span>Tapez <code>ls</code></span> pour lister</p>`);
    expect(blocks.map(sourceOf)).toEqual([
      "Première ligne\nDeuxième ligne",
      "<b1>Tapez </b1> pour lister",
      "Ligne un\nligne deux",
      "<b1>Tapez </b1> pour lister",
    ]);
    setTranslation(blocks[0] as Block, "First line\nSecond line");
    expect(document.querySelector("p")?.innerHTML).toBe("<span>First line</span><br><span>Second line</span>");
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

  test("text with no size, such as brackets that only show when copied, isn't sent and stays as it is", () => {
    const html = `<p>Un fait<sup><a href="#"><span style="font-size: 0">[</span>12<span style="font-size: 0">]</span></a></sup>.</p>`;
    const [block] = page(html);
    expect(sourceOf(block as Block)).toBe("Un fait<a1>12</a1>.");
    setTranslation(block as Block, "A fact<a1>12</a1>.");
    expect(document.querySelector("p")?.textContent).toBe("A fact[12].");
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("formatting with no text of its own is left out, and text that looks like tags isn't marked", () => {
    const [icons, markup] = page(`<p>Un <i></i><b>deux</b> <img alt=""> trois</p><p>Tapez <b>&lt;b1&gt;</b> ici</p>`);
    expect(sourceOf(icons as Block)).toBe("Un <b1>deux</b1> trois");
    expect(sourceOf(markup as Block)).toBe("Tapez <b1> ici");
  });
});

describe("setTranslation and restoreOriginal", () => {
  test("text around plain spans goes in the element itself, not in one of them", () => {
    const html = `<p><span>10 ans</span> après l<span>'</span><b>élection</b><span>,</span> <span>il</span> part.</p>`;
    const [block] = page(html);
    expect(sourceOf(block as Block)).toBe("10 ans après l'<b1>élection</b1>, <b2>il</b2> part.");
    setTranslation(block as Block, "Ten years after the <b1>election</b1>, <b2>he</b2> leaves.");
    expect(document.querySelector("p")?.innerHTML).toBe(
      "<span></span>Ten years after the <span></span><b>election</b><span>,</span> <span>he</span> leaves.",
    );
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("the space at the end of a block stays last when an earlier node is emptied", () => {
    const [block] = page(`<p><b>Prix</b> <span>dix</span> euros <button style="display: inline-block">ok</button></p>`);
    setTranslation(block as Block, "<b1>Price</b1> 10 euros");
    expect(document.querySelector("p")?.textContent).toBe("Price 10 euros ok");
  });

  test("a phrase in the last of two links has no space before the comma after it", () => {
    const [block] = page(`<p>un <a href="#">physicien</a> <a href="#">allemand</a>, né ici.</p>`);
    setTranslation(block as Block, "a <a1></a1><a2>German physicist</a2>, born here.");
    expect(document.querySelector("p")?.textContent?.replace(/\s+/g, " ")).toBe("a German physicist, born here.");
  });

  test("text with only plain spans to go in gets a node of its own, removed on restore", () => {
    const html = `<p><b>Note</b><span>dix</span><span> ans</span><a href="#">ici</a></p>`;
    const [block] = page(html);
    setTranslation(block as Block, "<b1>Note</b1> ten years <a2>here</a2>");
    expect(document.querySelector("p")?.innerHTML).toBe(
      `<b>Note</b> ten years <span></span><span></span><a href="#">here</a>`,
    );
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("a translation that kept the tags goes into the same elements, and the link keeps working", () => {
    const html = `<p>Lire <a href="/guide">le guide <b>complet</b></a> et <em>ceci</em>.</p>`;
    const [block] = page(html);
    const link = document.querySelector("a");
    let clicks = 0;
    link?.addEventListener("click", (event) => {
      event.preventDefault();
      clicks++;
    });
    setTranslation(block as Block, "Read <a1>the <b2>full</b2> guide</a1> and <b3>this</b3>.");
    expect(document.body.innerHTML).toBe(`<p>Read <a href="/guide">the <b>full</b> guide</a> and <em>this</em>.</p>`);
    link?.click();
    expect(clicks).toBe(1);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
    expect(document.querySelector("a")).toBe(link);
  });

  test("a link around all of a block's text, split by a line break, keeps the translation inside it", () => {
    const html = `<p><a href="/x">Avant<br>après</a></p>`;
    const [block] = page(html);
    expect(sourceOf(block as Block)).toBe("Avant\naprès");
    setTranslation(block as Block, "Before\nafter");
    expect(document.body.innerHTML).toBe(`<p><a href="/x">Before<br>after</a></p>`);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("text with no node of its own between two tags gets a new node, removed on restore", () => {
    const html = `<p><b>Note</b><a href="#">lien</a></p>`;
    const [block] = page(html);
    setTranslation(block as Block, "<b1>Remarque</b1> : <a2>link</a2> ici");
    expect(document.body.innerHTML).toBe(`<p><b>Remarque</b> : <a href="#">link</a> ici</p>`);
    expect(block?.added).toHaveLength(2);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("a page's space at a gap's edge stays where the translation has one too, not doubled, or before a colon without", () => {
    const html = `<p><b><a href="#">6</a> <a href="#">décembre</a></b><span>\u00a0</span>: le <a href="#">parti</a> gagne.</p>`;
    const [block] = page(html);
    setTranslation(block as Block, "<b1><a2>6</a2> <a3>December</a3></b1> : the <a4>party</a4> wins.");
    expect(document.querySelector("p")?.textContent).toBe("6 December\u00a0: the party wins.");
    setTranslation(block as Block, "<b1><a2>6</a2> <a3>December</a3></b1>: the <a4>party</a4> wins.");
    expect(document.querySelector("p")?.textContent).toBe("6 December: the party wins.");
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html.replace("\u00a0", "&nbsp;"));
  });

  test("words moved past a tag left empty don't get the page's space before them twice or at the start", () => {
    const html = `<li><a href="#">5 décembre</a><span>\u00a0</span>: en <a href="#">Gambie</a>, réélu.</li>`;
    const [block] = page(html);
    setTranslation(block as Block, "<a1></a1>5 December : in <a2>Gambia</a2>, re-elected.");
    expect(document.querySelector("li")?.textContent).toBe("5 December : in Gambia, re-elected.");
    // A tag left empty after the page's space: the words that follow it don't add a second.
    setTranslation(block as Block, "<a1>5 December</a1><a2></a2> : in Gambia, re-elected.");
    expect(document.querySelector("li")?.textContent).toBe("5 December : in Gambia, re-elected.");
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html.replace("\u00a0", "&nbsp;"));
  });

  test("the page's no-break spaces don't pile up where text was emptied, or stay inside quotes, and all come back", () => {
    const s = "<span>&nbsp;</span>";
    const html = `<p><b>Sargon</b> («${s}Roi légitime${s}»${s}; «${s}loyal${s}») fonde l'<a href="#">empire</a>, dit «${s}<a href="#">impérial</a>${s}».</p>`;
    const [block] = page(html);
    const text = () => document.querySelector("p")?.textContent;
    for (const reply of [
      '<b1>Sargon</b1> ("legitimate", "loyal") founds the <a2>empire</a2>, called "<a3>imperial</a3>".',
      // Every tag lost, then one found again.
      'Sargon ("legitimate", "loyal") founds the empire, called "imperial".',
      '<b1></b1><a2></a2>Sargon ("legitimate", "loyal") founds the empire, called "<a3>imperial</a3>".',
    ]) {
      setTranslation(block as Block, reply);
      expect(text()).toBe('Sargon ("legitimate", "loyal") founds the empire, called "imperial".');
    }
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("a page's space between two words stays when the translation lost it", () => {
    const [block] = page(`<p>Le <b>roi</b>\u00a0<a href="#">Sargon</a> règne</p>`);
    setTranslation(block as Block, "King<b1> king</b1><a2>Sargon</a2> reigns");
    expect(document.querySelector("p")?.textContent).toBe("King king\u00a0Sargon reigns");
  });

  test("a page's space between two links stays when the translation lost it, whatever is on either side", () => {
    const [block] = page(`<p>Note <a href="#">Bonjour.</a> <a href="#">Salut !</a> <i>Fin</i> ici</p>`);
    setTranslation(block as Block, "Note <a1>Hello.</a1><a2>こんにちは</a2><b3>終わり</b3> here");
    expect(document.querySelector("p")?.textContent).toBe("Note Hello. こんにちは 終わり here");
  });

  test("a blank to fill in and a line's indent keep their width, and a space that doesn't show isn't the one kept", () => {
    const s = "\u00a0";
    for (const [html, reply, shown] of [
      [
        `<b>Nom :</b> <u>${s}${s}${s}</u> <b>Prénom :</b> ici`,
        "<b1>Name:</b1> <b2>First name:</b2> here",
        `Name: ${s}${s}${s} First name: here`,
      ],
      [
        `Liste :<br><span>${s}</span><span>${s}</span><b>Un</b> chat`,
        "List:\n<b1>One</b1> cat",
        `List:${s}${s}One cat`,
      ],
      [
        `<b>Un</b><span style="font-size: 0">${s}</span> <i>mot</i> ici`,
        "<b1>A</b1> <b2>word</b2> here",
        `A${s} word here`,
      ],
      [
        `<span style="white-space: pre-wrap"><b>Nom :</b> <u>     </u> <b>Prénom :</b> ici</span>`,
        "<b1>Name:</b1> <b2>First name:</b2> here",
        "Name:       First name: here",
      ],
      [
        `<a href="#">Rouge</a> <span style="background: red"><!-- -->${s}</span> <a href="#">Bleu</a> ici`,
        "<a1>Red</a1> <a2>Blue</a2> here",
        `Red ${s} Blue here`,
      ],
    ] as const) {
      const [block] = page(`<p>${html}</p>`);
      setTranslation(block as Block, reply);
      expect(document.querySelector("p")?.textContent).toBe(shown);
    }
  });

  test("spaces next to code or a picture stay, so it isn't stuck to the words around it", () => {
    for (const [html, reply, shown] of [
      [
        `Voir <a href="#">Installer</a> <code>npm</code> <a href="#">ici</a> donc`,
        "See <a1>Install</a1> <a2>here</a2> so",
        "See Install npm here so",
      ],
      [
        `Voir <a href="#">Installer</a> <code>npm</code>: voir <a href="#">ici</a>`,
        "See <a1>Install</a1>: see <a2>here</a2>",
        "See Install npm: see here",
      ],
      [
        `Voir <a href="#">Installer</a> <code>npm</code> est <a href="#">ici</a>`,
        "See <a1>Install</a1> is <a2>here</a2>",
        "See Install npm is here",
      ],
      [
        `<b>Lancez</b> <code>npm</code><br style="display:none"> puis <a href="#">ici</a>`,
        "<b1>Run</b1> then <a2>here</a2>",
        "Run npm then here",
      ],
      [
        `<a href="#">Un</a> ou <code>x</code> ou <a href="#">Deux</a> ici`,
        "<a1>One</a1> <a2>Two</a2> here",
        "One xTwo here",
      ],
      [
        `<b>Nom</b><span style="position: relative">\u00a0</span>: <a href="#">Sargon</a> dort`,
        "<b1>Name</b1>: <a2>Sargon</a2> sleeps",
        "Name: Sargon sleeps",
      ],
      [`Lancez <b>npm</b> <code>install</code> <i>maintenant</i>`, "Run npm now", "Run npm now install "],
      [
        `Le <a href="#">roi</a>\u00a0<style></style>\u00a0<a href="#">Sargon</a> dort`,
        "The <a1>king</a1> <a2>Sargon</a2> sleeps",
        "The king\u00a0Sargon sleeps",
      ],
    ] as const) {
      const [block] = page(`<p>${html}</p>`);
      const before = document.body.innerHTML;
      setTranslation(block as Block, reply);
      expect(document.querySelector("p")?.textContent).toBe(shown);
      restoreOriginal(block as Block);
      expect(document.body.innerHTML).toBe(before);
    }
  });

  test("code or a picture between two links doesn't change what is sent", () => {
    const [block] = page(`<p>Le <a href="#">roi</a><img alt=""><a href="#">Sargon</a> et<code>x</code> lui</p>`);
    expect(block?.lines[0]?.source).toBe("Le <a1>roi</a1><a2>Sargon</a2> et lui");
  });

  test("a picture on a line of its own still ends the text before it", () => {
    const blocks = page(`<div>Texte avant <img alt="" style="display: block"> texte après</div>`);
    expect(blocks.map((b) => b.text)).toEqual(["Texte avant", "texte après"]);
  });

  test("a page's space after a full stop or before a bracket stays when the translation lost it", () => {
    const [block] = page(`<p><b>Attention !</b> <span>Le chat</span> <a href="#">dort</a></p>`);
    setTranslation(block as Block, "<b1>Warning!</b1>The cat <a2>sleeps</a2>");
    expect(document.querySelector("p")?.textContent).toBe("Warning! The cat sleeps");
    setTranslation(block as Block, "<b1>Warning</b1>(the cat)<a2>sleeps</a2>");
    expect(document.querySelector("p")?.textContent).toBe("Warning (the cat) sleeps");
    setTranslation(block as Block, "<b1>Warning</b1>: the cat <a2>sleeps</a2>");
    expect(document.querySelector("p")?.textContent).toBe("Warning: the cat sleeps");
    // A word ending in a vowel sign, as many do in Hindi.
    setTranslation(block as Block, "<b1>चेतावनी</b1>बिल्ली <a2>सोती है</a2>");
    expect(document.querySelector("p")?.textContent).toBe("चेतावनी बिल्ली सोती है");
  });

  test("a space the page took out while it was emptied gets its text back", () => {
    const html = `<p>Le <a href="#">roi</a> <span>grand</span> <b>Sargon</b> dort</p>`;
    for (const takeOut of [(_: Text) => document.querySelector("p")?.normalize(), (space: Text) => space.remove()]) {
      const [block] = page(html);
      setTranslation(block as Block, "The <a1>king</a1>, great <b2>Sargon</b2> sleeps");
      const [space] = block?.emptied.keys() ?? [];
      takeOut(space as Text);
      expect((space as Text).isConnected).toBe(false);
      restoreOriginal(block as Block, new Set([space as Text]));
      expect(document.body.innerHTML).toBe(html);
    }
    // Two in a row, which normalize() takes out together.
    page(`<p>Le <a href="#">roi</a><b>Sargon</b> dort</p>`);
    document.querySelector("a")?.after(" ", "\u00a0");
    const [row] = collectBlocks(document.body);
    setTranslation(row as Block, "The <a1>king</a1>, <b2>Sargon</b2> sleeps");
    const spaces = [...(row?.emptied.keys() ?? [])];
    document.querySelector("p")?.normalize();
    restoreOriginal(row as Block, new Set(spaces));
    expect(document.querySelector("p")?.textContent).toBe("Le roi \u00a0Sargon dort");
    // One next to a node Nook added.
    const plain = `<p>Le <a href="#">roi</a> <span>dort</span><span> bien</span></p>`;
    const [beside] = page(plain);
    setTranslation(beside as Block, "The <a1>king</a1>, asleep");
    expect(beside?.added).toHaveLength(1);
    const [gone] = beside?.emptied.keys() ?? [];
    (gone as Text).remove();
    restoreOriginal(beside as Block, new Set([gone as Text]));
    expect(document.body.innerHTML).toBe(plain);
    // The page also changed what stood next to it: the text comes back, but the page keeps its place.
    const [block] = page(html);
    setTranslation(block as Block, "The <a1>king</a1>, great <b2>Sargon</b2> sleeps");
    const [space] = block?.emptied.keys() ?? [];
    (space as Text).remove();
    document.querySelector("span")?.remove();
    restoreOriginal(block as Block, new Set([space as Text]));
    expect((space as Text).data).toBe(" ");
    expect((space as Text).isConnected).toBe(false);
  });

  test("a page writing into a space Nook emptied keeps what it wrote", () => {
    const [block] = page(`<p>Un <b>deux</b> <i>trois</i></p>`);
    setTranslation(block as Block, "One two three");
    const [space] = block?.emptied.keys() ?? [];
    (space as Text).data = " et ";
    restoreOriginal(block as Block, new Set([space as Text]));
    expect(document.body.innerHTML).toBe("<p>Un <b>deux</b> et <i>trois</i></p>");
  });

  test("new text after a block's last tag goes before the page's space there, with its own space kept", () => {
    const [block] = page(`<p>Ville : <a href="#">Paris</a> </p>`);
    setTranslation(block as Block, "City: <a1>Paris</a1> is the capital");
    expect(block?.whole.size).toBe(0);
    expect(document.querySelector("p")?.innerHTML).toBe(`City: <a href="#">Paris</a> is the capital `);
  });

  test("a block whose elements the page replaced since it was collected gets plain text", () => {
    const [block] = page(`<p><b>Note</b><a href="#">lien</a></p>`);
    document.querySelector("a")?.replaceWith(Object.assign(document.createElement("a"), { textContent: "lien" }));
    setTranslation(block as Block, "<b1>Remarque</b1> : <a2>link</a2>");
    expect(block?.whole.size).toBe(1);
    // The page's new link keeps its own text; the observer in page.ts collects it again.
    expect(document.querySelector("p")?.textContent).toBe("Remarque : linklien");
  });

  test("a formatted block with page text that looks like a tag in any spelling is sent as it is", () => {
    const [block] = page(`<p>Press <b>Ctrl</b> then type <A1></p>`.replace("<A1>", "&lt;A1&gt;"));
    expect(block?.lines[0]?.format).toBeUndefined();
  });

  test("a translation whose tags moved goes in as plain text instead", () => {
    const html = `<p>Un <b>rouge</b> <a href="#">vélo</a></p>`;
    const [block] = page(html);
    setTranslation(block as Block, "A <a2>bike</a2> that is <b1>red</b1>");
    expect(document.body.innerHTML).toBe(`<p>A bike that is red<b></b><a href="#"></a></p>`);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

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
    expect(document.body.innerHTML).toBe(`<p>The cat is very tired.<b></b><a href="#"></a></p>`);
    // Translating again replaces the added node.
    setTranslation(block as Block, "The cat is tired.");
    expect(document.body.innerHTML).toBe(`<p>The cat is tired.<b></b><a href="#"></a></p>`);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
    expect(document.querySelector("b")).toBe(bold);
  });

  test("text that only looks like tags stays in a block's translation", () => {
    const [block] = page("<p>Tapez <b>&lt;b1&gt;</b> ici</p>");
    setTranslation(block as Block, "Type <b1> here");
    expect(block?.element.textContent).toBe("Type <b1> here");
  });

  test("a page writing into a node Nook added to a formatted block keeps it; the rest goes back", () => {
    const [block] = page(`<p><b>Note</b><a href="#">lien</a></p>`);
    setTranslation(block as Block, "<b1>Remarque</b1> : <a2>link</a2> ici");
    const added = block?.added.at(-1) as Text;
    added.data = " ici !";
    restoreOriginal(block as Block, new Set([added]));
    expect(document.body.innerHTML).toBe(`<p><b>Note</b><a href="#">lien</a> ici !</p>`);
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

describe("lines", () => {
  // biome-ignore lint/performance/useDomNodeTextContent: the lines as the page shows them, <br> included.
  const shown = () => document.querySelector("p")?.innerText;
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

  test("lines in one text node each get their translation, with the breaks and indents between them kept", () => {
    const html = `<p ${PRE}>・Licence\n　∟PNG et UV\n----\nhttps://example.com/a\n\nFin </p>`;
    const [block] = page(html);
    expect(sourceOf(block as Block)).toBe("・Licence\n∟PNG et UV\nFin");
    expect(block?.lines.map((l) => l.apart)).toEqual([false, false, true]);
    const node = document.querySelector("p")?.firstChild;
    setTranslation(block as Block, "・License\n∟PNG and UV\nEnd");
    expect(document.querySelector("p")?.textContent).toBe(
      "・License\n　∟PNG and UV\n----\nhttps://example.com/a\n\nEnd ",
    );
    expect(document.querySelector("p")?.childNodes).toHaveLength(1);
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
    expect(document.querySelector("p")?.firstChild).toBe(node);
  });

  test("links and lines share text nodes: each line keeps its own links, numbered through the block", () => {
    const html = `<p ${PRE}>Voir <a href="#">ici</a> et\nlà : <a href="#">lien</a>\n<a href="#">seul</a>\nfin</p>`;
    const [block] = page(html);
    expect(sourceOf(block as Block)).toBe("Voir <a1>ici</a1> et\nlà : <a2>lien</a2>\n<a3>seul</a3>\nfin");
    setTranslation(block as Block, "See <a1>here</a1> and\nthere: <a2>link</a2> too\n<a3>alone</a3>\nend");
    expect(document.querySelector("p")?.innerHTML).toBe(
      `See <a href="#">here</a> and\nthere: <a href="#">link</a> too\n<a href="#">alone</a>\nend`,
    );
    // A line that lost its tag goes in as plain text, on its own line; the others keep theirs.
    setTranslation(block as Block, "See here and\nthere: <a2>link</a2>\nalone\nend");
    expect(shown()).toBe("See here and\nthere: link\nalone\nend");
    setTranslation(block as Block, "See <a1>here</a1> and\nthere: link\nalone\nend");
    expect(shown()).toBe("See here and\nthere: link\nalone\nend");
    restoreOriginal(block as Block);
    expect(document.body.innerHTML).toBe(html);
  });

  test("text next to an element that runs over a line break stays on its own line", () => {
    for (const [html, replies] of [
      [
        `<p>Un <b>deux<br>trois</b> quatre</p>`,
        ["One <b1>two</b1> more\nSo <b2>three</b2> four", "One two more\nSo three four"],
      ],
      [
        `<p><b>Un<br>deux <i>trois</i></b> quatre</p>`,
        ["One\nThen <b1>two <b2>three</b2></b1> four", "One\nThen two three four"],
      ],
      [
        `<p ${PRE}>Un <b>deux\ntrois</b> quatre</p>`,
        ["One <b1>two</b1> more\nSo <b2>three</b2> four", "One two more\nSo three four"],
      ],
    ] as const) {
      const [block] = page(html);
      for (const reply of replies) {
        setTranslation(block as Block, reply);
        expect(shown()).toBe(stripTags(reply));
      }
      restoreOriginal(block as Block);
      expect(document.body.innerHTML).toBe(html);
    }
  });

  test("a page writing into the node that holds a whole line keeps it, once, and the other lines go back", () => {
    const [block] = page(`<p>Un <b>deux</b> trois<br>quatre</p>`);
    setTranslation(block as Block, "One two three\nfour");
    const added = block?.added[0] as Text;
    added.data = "New text";
    restoreOriginal(block as Block, new Set([added]));
    expect(shown()).toBe("New text\nquatre");
  });

  test("a page writing its own text into a node that held a whole line gets the rest of the line back", () => {
    const [block] = page(`<p style="white-space: pre-line">Un\nVoir <a href="#">ici</a> et</p>`);
    setTranslation(block as Block, "One\nSee here and");
    const node = block?.nodes[0] as Text;
    node.data = "Un\nRegarder ";
    restoreOriginal(block as Block, new Set([node]));
    expect(document.querySelector("p")?.textContent).toBe("Un\nRegarder ici et");
  });
});
