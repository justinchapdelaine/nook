import { expect, test } from "vitest";
import { droppedWords, keepTags, placeTags, repairTags, strayBrackets, tagWords } from "./keep-tags";
import { fromWire, replyTagsFor, toWire } from "./tags";

const source = "Read <a1>the <b2>full</b2> guide</a1> and <b3>this</b3> today.";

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

test("repairTags puts a note's number back right after the word it follows", () => {
  const cities = "d'<a1>Adab</a1>, d'<a2>Umma</a2> et de Nippur<a3>18</a3>.";
  // Every link, or only the note's, left out.
  const kept = "from <a1>Adab</a1>, <a2>Umma</a2>, and Nippur<a3>18</a3>.";
  expect(repairTags(cities, "from Adab, Umma, and Nippur18.")).toBe(kept);
  expect(repairTags(cities, "from <a1>Adab</a1>, <a2>Umma</a2>, and Nippur18.")).toBe(kept);
  // A name right before a note's number is a whole word too.
  expect(repairTags("en <a1>Iran</a1><a2>9</a2>.", "in Iran9.")).toBe("in <a1>Iran</a1><a2>9</a2>.");
  expect(repairTags("En <a1>1990</a1><a2>3</a2>, le roi", "In 19903, le roi")).toBe(
    "In <a1>1990</a1><a2>3</a2>, le roi",
  );
  // Two notes in a row, one of which kept its tag.
  expect(repairTags("mot<a1>3</a1><a2>28</a2>", "word328")).toBe("word<a1>3</a1><a2>28</a2>");
  expect(repairTags("mot<a1>3</a1><a2>28</a2>", "word3<a2>28</a2>")).toBe("word<a1>3</a1><a2>28</a2>");
});

test("a note's number isn't taken for another number in the text", () => {
  const note = (source: string, reply: string) => placeTags(source, reply, new Map());
  expect(note("18 villes, dont Nippur<a1>18</a1>", "Nippur18 and 18 cities")).toBe("Nippur<a1>18</a1> and 18 cities");
  // Right after a year.
  expect(note("en 2009<a1>18</a1>, puis 2018", "in 200918, then 2018")).toBe("in 2009<a1>18</a1>, then 2018");
  // The same note twice: each keeps its place, unless the reply left one out.
  const twice = "roi<a1>29</a1> puis dieu<a2>29</a2>";
  expect(note(twice, "king29 then god29")).toBe("king<a1>29</a1> then god<a2>29</a2>");
  expect(note(twice, "king then god29")).toBeUndefined();
  expect(note("en 2009.<a1>18</a1> Il a 18 ans", "died.18 He is 18")).toBe("died.<a1>18</a1> He is 18");
  // Nor for part of a number, in the page or only in the reply.
  expect(note("à 3,5 km<a1>5</a1>", "3.5 km5 away")).toBe("3.5 km<a1>5</a1> away");
  expect(note("1 200 villes, dont Nippur<a1>200</a1>", "1,200 cities, Nippur200 too")).toBe(
    "1,200 cities, Nippur<a1>200</a1> too",
  );
  expect(note("Ur<a1>5</a1>, deux millions et demi", "Ur5, 2.5 million")).toBe("Ur<a1>5</a1>, 2.5 million");
  // With a unit's exponent the same, either could be the note, and no other number is.
  expect(note("À Nippur<a1>2</a1>, 5 km2 fouillés par 2 rois", "Nippur2, 5 km2 by 2 kings")).toBeUndefined();
  expect(note("À Nippur<a1>2</a1>, 5 km2 fouillés", "5 km2 excavated at Nippur2")).toBeUndefined();
  expect(note("5 km<b1>2</b1>, dit Paul<a2>2</a2>", "Paul2 says 5 km2")).toBeUndefined();
  // Nor when the translation has a unit the page spelled out, and sets the note apart.
  expect(note("Nippur<a1>2</a1> couvre 5 mètres carrés", "Nippur 2 covers 5 m2")).toBeUndefined();
  expect(note("Nippur<a1>2</a1> a deux rois", "Nippur2 has 2 kings")).toBeUndefined();
  // A number that stands apart in the page is no note.
  expect(note("le <a1>18</a1> mai", "May18")).toBeUndefined();
});

test("placeTags finds a note's number inside other formatting, and the words before it", () => {
  const source = "<b1>La ville de <a2>Nippur</a2><a3>18</a3></b1> est grande";
  const alone = new Map([["La ville de Nippur18", "The city of Nippur18"]]);
  expect(placeTags(source, "So the city of Nippur18 is big", alone)).toBe(
    "So <b1>the city of <a2>Nippur</a2><a3>18</a3></b1> is big",
  );
});

test("a note's number doesn't cost other tags their place", () => {
  const place = (source: string, reply: string, alone: [string, string][] = []) =>
    placeTags(source, reply, new Map(alone));
  // The note went after the links that follow it in the page.
  expect(
    place("Selon Dupont<a1>1</a1>, <a2>Paris</a2> et <a3>Ur</a3> sont grandes", "Paris and Ur are big, says Dupont1"),
  ).toBe("<a1></a1><a2>Paris</a2> and <a3>Ur</a3> are big, says Dupont1");
  expect(place("Selon Dupont<a1>1</a1>, <a2>Paris</a2> a 1 fleuve", "Paris has 1 river, says Dupont1")).toBe(
    "Paris has 1 river, says Dupont<a1>1</a1><a2></a2>",
  );
  expect(
    place("Selon Dupont<a1>1</a1>, <a2>Paris</a2> dépasse <a3>Ur</a3>", "Ur, says Dupont1, is smaller than Paris"),
  ).toBe("Ur, says Dupont<a1>1</a1>, is smaller than <a2>Paris</a2><a3></a3>");
  // A linked name comes again with a note, or only the one with a note is linked.
  const kings = "Nippur is a city. The kings of Nippur18";
  expect(place("Nippur est une ville. Les rois de <a1>Nippur</a1><a2>18</a2>", kings)).toBe(
    "Nippur is a city. The kings of <a1>Nippur</a1><a2>18</a2>",
  );
  expect(place("Paul<a1>1</a1> est roi, dit <a2>Paul</a2>", "Paul1 is king, he says")).toBe(
    "Paul<a1>1</a1><a2></a2> is king, he says",
  );
  expect(
    place("<a1>Nippur</a1> est une ville. Les rois de Nippur<a2>18</a2>", "Nippur is a city. The kings of Nippur18"),
  ).toBe("<a1>Nippur</a1> is a city. The kings of Nippur<a2>18</a2>");
  // The words translated alone lost the note that is inside the tag.
  expect(place("<b1>Nippur<a2>18</a2></b1> est grande", "So Nippur18 is big", [["Nippur18", "Nippur"]])).toBe(
    "So <b1>Nippur<a2>18</a2></b1> is big",
  );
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

test("a closing tag the reply didn't open stays as text, so the text goes again without tags", () => {
  const reply = fromWire("Lisez </a> le guide");
  expect(reply).toBe("Lisez </a> le guide");
  expect(keepTags("Read <a1>the guide</a1>", reply)).toBeUndefined();
});

test("page text that only looks like Nook's tags goes and comes back as written", () => {
  const text = "Close the link with </a1> here";
  expect(toWire(text)).toBe(text);
  expect(keepTags(text, replyTagsFor(text)("Fermez le lien avec </a1> ici"))).toBe("Fermez le lien avec </a1> ici");
});

test("a closing tag left in a reply to text without tags is stripped", () => {
  expect(keepTags("The cat sleeps", "Le chat</a> dort")).toBe("Le chat dort");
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
