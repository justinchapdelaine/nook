import { expect, test } from "vitest";
import { checkTags, fromWire, hasTags, looksLikeTags, openTags, parseTags, stripTags, toWire } from "./tags";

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

test("the model sees tags as real HTML, and its reply comes back in Nook's own", () => {
  const text = "Read <a1>the <b2>full</b2> guide</a1> and <b3>this</b3>.";
  expect(toWire(text)).toBe("Read <a id=1>the <b id=2>full</b> guide</a> and <b id=3>this</b>.");
  expect(fromWire(toWire(text))).toBe(text);
  // Written another way: quotes, case, spaces, tags in another order.
  expect(fromWire('<B id="3">ceci</B> et <a ID = 1>le guide</ a>')).toBe("<b3>ceci</b3> et <a1>le guide</a1>");
  // A closing tag closes the latest open tag of its name.
  expect(fromWire("<a id=1>x <b id=2>y <b id=3>z</b></b></a>")).toBe("<a1>x <b2>y <b3>z</b3></b2></a1>");
});

test("page text that a reply's tags could be read as is never sent with tags", () => {
  for (const text of ["Close it with </a>", "<b id=2>", "Write <A1>"]) expect(looksLikeTags(text)).toBe(true);
  // Other HTML written out as text can't be read as tags, so the block keeps its links and bold.
  for (const text of ["Use <b> for bold", "<a href=x>", "a <br> b", "x < y", "<abbr>"])
    expect(looksLikeTags(text)).toBe(false);
});

test("the small helpers", () => {
  expect(hasTags("a <b12>b</b12>")).toBe(true);
  expect(hasTags("a <b>b</b> <a0>")).toBe(false);
  expect(stripTags(source)).toBe("Read the full guide and this today.");
  expect(openTags("a <a1>b <b2>c</b2>")).toBe(1);
  expect(openTags(source)).toBe(0);
});
