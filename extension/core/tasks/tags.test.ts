import { expect, test } from "vitest";
import {
  checkTags,
  droppedWords,
  fromWire,
  hasTags,
  keepTags,
  looksLikeTags,
  openTags,
  parseTags,
  placeTags,
  repairTags,
  replyTagsFor,
  strayBrackets,
  stripTags,
  tagWords,
  toWire,
} from "./tags";

const source = "Read <a1>the <b2>full</b2> guide</a1> and <b3>this</b3> today.";

test("parseTags reads nested tags, and says when they don't close in order", () => {
  expect(parseTags("x <a1>y <b2>z</b2></a1>")).toEqual({
    children: ["x ", { id: 1, kind: "a", children: ["y ", { id: 2, kind: "b", children: ["z"] }] }],
  });
  expect(parseTags("<a1>x <b2>y</a1></b2>")).toEqual({ problem: "misnested" });
  expect(parseTags("<a1>x")).toEqual({ problem: "unclosed" });
  expect(parseTags("<a1>x</a1> <a1>y</a1>")).toEqual({ problem: "repeated" });
  expect(parseTags("<a1>x</b1>")).toEqual({ problem: "misnested" });
});

test("checkTags takes a translation with the same tags, in the same places, whatever the words", () => {
  expect(checkTags(source, "Lisez <a1>le guide <b2>complet</b2></a1> et <b3>ceci</b3> aujourd'hui.").ok).toBe(true);
});

test("checkTags turns down tags dropped, added, moved, swapped or emptied", () => {
  const problem = (translation: string) => {
    const check = checkTags(source, translation);
    return check.ok ? "ok" : check.problem;
  };
  expect(problem("Lisez <a1>le guide complet</a1> et <b3>ceci</b3>.")).toBe("missing tag");
  expect(problem("Lisez <a1>le <b2>guide</b2></a1> <b3>ceci</b3> <b4>x</b4>.")).toBe("unknown tag");
  expect(problem("Lisez <b1>le <b2>guide</b2></b1> <b3>ceci</b3>.")).toBe("unknown tag");
  expect(problem("Lisez <a1>le guide</a1> <b2>complet</b2> <b3>ceci</b3>.")).toBe("moved");
  expect(problem("<b3>Ceci</b3> et <a1>le <b2>guide</b2></a1>.")).toBe("moved");
  expect(problem("Lisez <a1>le <b2> </b2> guide</a1> <b3>ceci</b3>.")).toBe("empty tag");
  expect(problem("Lisez <a1>le <b2>guide</a1></b2>")).toBe("misnested");
});

test("repairTags puts back a dropped tag around words that came through unchanged", () => {
  const named = "See <a1>Wikipedia</a1> for <b2>more</b2>.";
  expect(repairTags(named, "Voir Wikipedia pour <b2>plus</b2>.")).toBe("Voir <a1>Wikipedia</a1> pour <b2>plus</b2>.");
  // Words the reply translated, or that occur twice, can't be placed.
  expect(repairTags(named, "Voir <a1>Wikipédia</a1> pour plus.")).toBeUndefined();
  expect(repairTags("<a1>Nook</a1> and Nook", "Nook et Nook")).toBeUndefined();
  // Only whole words: "Nook" inside "Nooks" isn't it, but a name next to Japanese text is.
  expect(repairTags("See <a1>Nook</a1>", "Voir les Nooks")).toBeUndefined();
  expect(repairTags("<b1>5</b1> cats", "15 chats")).toBeUndefined();
  expect(repairTags("See <a1>Nook</a1>", "Nookを見る")).toBe("<a1>Nook</a1>を見る");
  // Nor can a tag with tags inside it.
  expect(repairTags(source, "Lisez le guide complet et <b3>ceci</b3>.")).toBeUndefined();
});

test("keepTags keeps good tags, repairs what it can and otherwise strips them", () => {
  expect(keepTags("A <b1>B</b1>", "a <b1>b</b1>")).toBe("a <b1>b</b1>");
  expect(keepTags("<a1>Nook</a1> works", "Nook marche")).toBe("<a1>Nook</a1> marche");
  expect(keepTags("A <b1>B</b1>", "a b")).toBe("a b");
  expect(keepTags("A <b1>B</b1> <b2>C</b2>", "a <b2>c</b2> <b1>b</b1>")).toBe("a c b");
  // Tags the model wrote in another case or with spaces are taken as Nook's, or stripped whatever their spelling.
  expect(keepTags("A <a1>B</a1>", "a <A1>b</ A1>")).toBe("a <a1>b</a1>");
  expect(keepTags("A <a1>B</a1> <b2>C</b2>", "a <b2>c</B2> <A1>b</A1>")).toBe("a c b");
  // A text with no tags gets none back.
  expect(keepTags("A B", "a <b1>b</b1>")).toBe("a b");
});

test("droppedWords flags a reply that kept some tags but left out another, or left one empty", () => {
  const two = "Read <a1>the guide</a1> (<b2>in French</b2>)";
  expect(droppedWords(two, "Lisez <a1>le guide</a1>")).toBe(true);
  expect(droppedWords(two, "Lisez <a1>le guide</a1> (<b2></b2>)")).toBe(true);
  expect(droppedWords(two, "Lisez <a1>le guide</a1> (<b2> <a1></b2>)")).toBe(true);
  // A reply with no tags at all, or with a tag opened and never closed, most likely kept its words.
  expect(droppedWords(two, "Lisez le guide (en français)")).toBe(false);
  expect(droppedWords(two, "Lisez <a1>le guide</a1> (<b2>en français)")).toBe(false);
  expect(droppedWords(two, "Lisez <a1>le guide</a1> (<b2>en français</b2>)")).toBe(false);
  // A tag left out inside one that kept its words may have lost its own words there, so it counts.
  expect(droppedWords(source, "Lisez <a1>le guide</a1> et <b3>ceci</b3> aujourd'hui.")).toBe(true);
  // A tag written as another kind doesn't count as kept.
  expect(droppedWords(two, "Lisez <a1>le guide</a1> (<a2></a2>)")).toBe(true);
  expect(droppedWords("<a1>Read</a1> <b2>this</b2>", "<b1></b1> <b2>ceci</b2>")).toBe(true);
  // A tag around nothing but spaces in the source has no words to lose.
  expect(droppedWords("A<b1> </b1><a2>B</a2>", "a<a2>b</a2>")).toBe(false);
});

test("keepTags gives nothing when a dropped tag may have taken its words, so the text goes again", () => {
  expect(keepTags("Read <a1>the guide</a1> (<b2>in French</b2>)", "Lisez <a1>le guide</a1>")).toBeUndefined();
  expect(keepTags("Read <a1>the guide</a1> (<b2>in French</b2>)", "Lisez <A1>le guide</A1>")).toBeUndefined();
});

test("a reply with part of a tag left as text goes again without tags", () => {
  expect(keepTags("en <a1>Suisse</a1>.", "in <a1>Switzerland</a1>>")).toBeUndefined();
  expect(keepTags("en <a1>Suisse</a1> et <b2>ici</b2>.", "in <a1 Switzerland and <b2>here</b2>.")).toBeUndefined();
  // Brackets the source had too are the page's own.
  expect(strayBrackets("a -> <b1>b</b1>", "a -> <b1>b</b1>")).toBe(false);
  expect(keepTags("a -> <b1>b</b1>", "a -> <b1>b</b1>")).toBe("a -> <b1>b</b1>");
});

test("text whose own words look like tags is left as it is", () => {
  expect(keepTags("Write <b1> to start", "Écrivez <b1> pour commencer")).toBe("Écrivez <b1> pour commencer");
});

test("the model sees tags as real HTML, and its reply comes back in Nook's own", () => {
  const text = "Read <a1>the <b2>full</b2> guide</a1> and <b3>this</b3>.";
  expect(toWire(text)).toBe("Read <a id=1>the <b id=2>full</b> guide</a> and <b id=3>this</b>.");
  expect(fromWire(toWire(text))).toBe(text);
  // Written another way: quotes, case, spaces, tags in another order.
  expect(fromWire('<B id="3">ceci</B> et <a ID = 1>le guide</ a>')).toBe("<b3>ceci</b3> et <a1>le guide</a1>");
  // A closing tag closes the latest open tag of its name.
  expect(fromWire("<a id=1>x <b id=2>y <b id=3>z</b></b></a>")).toBe("<a1>x <b2>y <b3>z</b3></b2></a1>");
});

test("a closing tag the reply didn't open stays as text, so the text goes again without tags", () => {
  const reply = fromWire("Lisez </a> le guide");
  expect(reply).toBe("Lisez </a> le guide");
  expect(keepTags("Read <a1>the guide</a1>", reply)).toBeUndefined();
});

test("page text that a reply's tags could be read as is never sent with tags", () => {
  for (const text of ["Close it with </a>", "<b id=2>", "Write <A1>"]) expect(looksLikeTags(text)).toBe(true);
  // Other HTML written out as text can't be read as tags, so the block keeps its links and bold.
  for (const text of ["Use <b> for bold", "<a href=x>", "a <br> b", "x < y", "<abbr>"])
    expect(looksLikeTags(text)).toBe(false);
});

test("page text that only looks like Nook's tags goes and comes back as written", () => {
  const text = "Close the link with </a1> here";
  expect(toWire(text)).toBe(text);
  expect(keepTags(text, replyTagsFor(text)("Fermez le lien avec </a1> ici"))).toBe("Fermez le lien avec </a1> ici");
});

test("a closing tag left in a reply to text without tags is stripped", () => {
  expect(keepTags("The cat sleeps", "Le chat</a> dort")).toBe("Le chat dort");
});

test("the small helpers", () => {
  expect(hasTags("a <b12>b</b12>")).toBe(true);
  expect(hasTags("a <b>b</b> <a0>")).toBe(false);
  expect(stripTags(source)).toBe("Read the full guide and this today.");
  expect(openTags("a <a1>b <b2>c</b2>")).toBe(1);
  expect(openTags(source)).toBe(0);
});

test("tagWords lists each tag's words, outer tags first", () => {
  expect(tagWords(source)).toEqual(["the full guide", "full", "this"]);
  expect(tagWords("A<b1> </b1>")).toEqual([]);
});

test("placeTags puts tags back around their words translated alone, where they occur once", () => {
  const two = "Read <a1>the guide</a1> on <b2>Mars</b2>.";
  const alone = new Map([["the guide", "le guide."]]);
  // The words translated alone, without the full stop a model may add; a name as it is, in another case.
  expect(placeTags(two, "Lisez le guide sur mars.", alone)).toBe("Lisez <a1>le guide</a1> sur <b2>mars</b2>.");
  // A tag whose words aren't found, or occur twice, is left empty where the order allows, and the text never changes.
  expect(placeTags(two, "Lisez le mode d'emploi sur Mars.", alone)).toBe(
    "<a1></a1>Lisez le mode d'emploi sur <b2>Mars</b2>.",
  );
  expect(placeTags(two, "Le guide, le guide, sur Vénus.", alone)).toBeUndefined();
  // Tags keep their order: a later tag can't be placed before an earlier one.
  expect(placeTags("<a1>Nook</a1> and <a2>Mars</a2>", "Mars et Nook", new Map())).toBe(
    "Mars et <a1>Nook</a1><a2></a2>",
  );
  // Nested tags are placed inside their parent.
  expect(
    placeTags(
      source,
      "Lisez tout le guide et ceci aujourd'hui.",
      new Map([
        ["the full guide", "tout le guide"],
        ["full", "tout"],
        ["this", "ceci"],
      ]),
    ),
  ).toBe("Lisez <a1><b2>tout</b2> le guide</a1> et <b3>ceci</b3> aujourd'hui.");
  // Only for a translation that lost every tag.
  expect(placeTags(two, "Lisez <a1>le guide</a1>", alone)).toBeUndefined();
  // A letter whose lower case is longer (Turkish İ) elsewhere in the translation doesn't stop the others matching.
  expect(placeTags(two, "İstanbul'da le guide, Mars.", alone)).toBe("İstanbul'da <a1>le guide</a1>, <b2>Mars</b2>.");
});

test("placeTags leaves out a full stop the model added, and keeps punctuation the words had", () => {
  expect(
    placeTags("Read <a1>the guide</a1> now", "Lisez le guide maintenant", new Map([["the guide", "le guide …"]])),
  ).toBe("Lisez <a1>le guide</a1> maintenant");
  expect(
    placeTags(
      "Read <a1>What is Nook?</a1> now",
      "Lisez Qu'est-ce que Nook ? maintenant",
      new Map([["What is Nook?", "Qu'est-ce que Nook ?"]]),
    ),
  ).toBe("Lisez <a1>Qu'est-ce que Nook ?</a1> maintenant");
});
