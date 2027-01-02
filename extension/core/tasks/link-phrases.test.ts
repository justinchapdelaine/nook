import { expect, test } from "vitest";
import { joinLinks, needsAsking, placeWords, splitLinks, wordsToPlace } from "./link-phrases";
import { APART, checkTags } from "./tags";

const physicist = "le <a1>physicien</a1> <a2>allemand</a2> <a3>Wilhelm Röntgen</a3>";

test("joinLinks sends neighbouring links that read as one phrase as one link", () => {
  expect(joinLinks(physicist)).toBe("le <a1>physicien allemand</a1> <a3>Wilhelm Röntgen</a3>");
  expect(joinLinks("<b1><a2>Un</a2> <a3>deux</a3> <a4>trois</a4></b1> et <a5>x</a5>")).toBe(
    "<b1><a2>Un deux trois</a2></b1> et <a5>x</a5>",
  );
  // Words between them, a number, a capital, bold text or formatting inside keep them apart.
  for (const text of [
    "<a1>pain</a1> et <a2>vin</a2>",
    "<a1>28</a1> <a2>décembre</a2>",
    "<a1>Accueil</a1> <a2>Articles</a2>",
    "<a1>chat</a1> <b2>noir</b2>",
    "<a1>chat</a1> <a2><b3>très</b3> noir</a2>",
    "<a1>mot</a1><a2>collé</a2>",
    "ici <a1>un</a1> <a2>deux</a2> <a3>trois</a3> <a4>quatre</a4>",
    // Apart in the page, in a script without capitals, or a menu: links with no words around them.
    `ici <a1>chat</a1>${APART}<a2>noir</a2>`,
    "これ <a1>製品</a1> <a2>価格</a2>",
    "<a1>chat</a1> <a2>noir</a2>",
    // A labelled list.
    "Tags : <a1>santé</a1> <a2>climat</a2>",
    "<b1>Tags :</b1> <a2>santé</a2> <a3>climat</a3> ici",
  ])
    expect(joinLinks(text)).toBe(text);
});

test("splitLinks gives joined links their own words, and leaves all but the last empty when they changed places", () => {
  const observes = "<a1>Galilée</a1> <a2>observe Neptune</a2> ici";
  const alone = new Map([
    ["Galilée", "Galileo."],
    ["observe Neptune", "Watch Neptune"],
  ]);
  const joined = "<a1>Galileo observes Neptune</a1> here";
  // Nothing found yet: the last link has it all, until the words translated alone are in.
  const first = splitLinks(observes, joined);
  expect(first).toBe("<a1></a1><a2>Galileo observes Neptune</a2> here");
  expect(wordsToPlace(observes, first)).toEqual(["Galilée", "observe Neptune"]);
  const split = "<a1>Galileo</a1> <a2>observes Neptune</a2> here";
  expect(placeWords(observes, first, alone)).toBe(split);
  expect(wordsToPlace(observes, split)).toEqual([]);
  expect(placeWords(observes, split, alone)).toBeUndefined();
  expect(checkTags(observes, split).ok).toBe(true);

  const words = new Map([
    ["physicien", "physicist"],
    ["allemand", "German"],
  ]);
  const swapped = splitLinks(physicist, "the <a1>German physicist</a1> <a3>Wilhelm Röntgen</a3>", words);
  expect(swapped).toBe("the <a1></a1><a2>German physicist</a2> <a3>Wilhelm Röntgen</a3>");
  expect(placeWords(physicist, swapped, words)).toBeUndefined();
});

test("splitLinks gives a link words left over next to its neighbour, but not an article alone", () => {
  const split = (reply: string, words: [string, string][]) =>
    splitLinks("le <a1>savant</a1> <a2>allemand</a2> <a3>connu</a3> dort", reply, new Map(words));
  const known: [string, string][] = [
    ["allemand", "German"],
    ["connu", "famed"],
  ];
  expect(split("the <a1>scholar German famed</a1> sleeps", known)).toBe(
    "the <a1>scholar</a1> <a2>German</a2> <a3>famed</a3> sleeps",
  );
  expect(split("the <a1>scholar German renowned</a1> sleeps", [["savant", "scholar"], ...known])).toBe(
    "the <a1>scholar</a1> <a2>German</a2> <a3>renowned</a3> sleeps",
  );
  expect(split("<a1>The German famed scientist</a1> sleeps", known)).toBe(
    "<a1></a1><a2></a2><a3>The German famed scientist</a3> sleeps",
  );
});

test("splitLinks keeps a space inside the end of a phrase", () => {
  const source = "un <a1>physicien</a1> <a2>allemand </a2>né ici";
  expect(splitLinks(source, "a <a1>German physicist </a1>born here")).toBe(
    "a <a1></a1><a2>German physicist</a2> born here",
  );
  const words = new Map([["physicien", "physicist"]]);
  expect(splitLinks(source, "a <a1>physicist German </a1>born here", words)).toBe(
    "a <a1>physicist</a1> <a2>German</a2> born here",
  );
});

test("splitLinks leaves links that placeTags placed as they are", () => {
  const berlin = "Il a rencontré à Berlin le <a1>savant</a1> <a2>allemand</a2> hier.";
  for (const placed of [
    "<a1></a1>In Berlin he met the <a2>German</a2> scientist yesterday.",
    "In Berlin he met the <a1>scientist</a1><a2></a2> from Germany yesterday.",
  ])
    expect(placeWords(berlin, placed, new Map([["savant", "scholar"]]))).toBeUndefined();
});

test("only a number or sign that stands in the translation as it is needs no translating on its own", () => {
  expect(needsAsking("18", "in the city of Nippur18")).toBe(false);
  // Written in other digits, or as a word, it is looked for by its translation.
  expect(needsAsking("18", "في مدينة نيبور١٨")).toBe(true);
  expect(needsAsking("2", "the two cities")).toBe(true);
  expect(needsAsking("2", "the two cities founded in 1200")).toBe(true);
  expect(needsAsking("2,5", "2.5 km")).toBe(true);
  expect(needsAsking("2,5", "2,5 km")).toBe(false);
  expect(needsAsking("[18]", "in the city of Nippur[18].")).toBe(false);
  expect(needsAsking("*", "in the city of Nippur*")).toBe(false);
  expect(needsAsking("Nippur", "the city of Nippur")).toBe(true);
});
