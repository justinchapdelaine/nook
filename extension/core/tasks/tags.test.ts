import { expect, test } from "vitest";
import { checkTags, hasTags, keepTags, openTags, parseTags, repairTags, stripTags } from "./tags";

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
  expect(keepTags("A <a1>B</a1> <b2>C</b2>", "a <A1>b</A1> c")).toBe("a b c");
  // A text with no tags gets none back.
  expect(keepTags("A B", "a <b1>b</b1>")).toBe("a b");
});

test("text whose own words look like tags is left as it is", () => {
  expect(keepTags("Write <b1> to start", "Écrivez <b1> pour commencer")).toBe("Écrivez <b1> pour commencer");
});

test("the small helpers", () => {
  expect(hasTags("a <b12>b</b12>")).toBe(true);
  expect(hasTags("a <b>b</b> <a0>")).toBe(false);
  expect(stripTags(source)).toBe("Read the full guide and this today.");
  expect(openTags("a <a1>b <b2>c</b2>")).toBe(1);
  expect(openTags(source)).toBe(0);
});
