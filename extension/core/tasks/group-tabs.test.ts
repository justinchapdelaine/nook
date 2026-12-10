import { expect, test } from "vitest";
import { estimateTokens, fitsContext, MAX_OUTPUT_TOKENS } from "./budget";
import {
  groupingPrompt,
  groupingSchema,
  itemsThatFit,
  MAX_ITEMS,
  MAX_NAME_CHARS,
  maxTokensForGrouping,
  parseGrouping,
  readItemLines,
} from "./group-tabs";

test("readItemLines reads each tab's number and title back from the prompt", () => {
  const [, user] = groupingPrompt(
    [
      { title: "Lentil soup (vegan)", address: "bbcgoodfood.com/soup" },
      { title: "", address: "example.org" },
    ],
    ["Trip"],
  );
  expect(readItemLines(user?.content ?? "")).toEqual([
    { n: 1, title: "Lentil soup (vegan)" },
    { n: 2, title: "Untitled" },
  ]);
});

test("the prompt numbers each tab, one a line with its address, and names existing groups", () => {
  const [system, user] = groupingPrompt(
    [
      { title: "Lentil soup\nrecipe", address: "bbcgoodfood.com/soup" },
      { title: "", address: "example.org" },
      { title: "Doc", address: `docs.google.com/document/d/${"a".repeat(80)}` },
    ],
    ["Travel", "  "],
  );
  expect(system?.content).toContain("exactly one group");
  expect(user?.content).toBe(
    [
      "Existing groups: Travel",
      "",
      "Tabs:",
      "1. Lentil soup recipe (bbcgoodfood.com/soup)",
      "2. Untitled (example.org)",
      `3. Doc (docs.google.com/document/d/${"a".repeat(52)}…)`,
    ].join("\n"),
  );
});

test("long titles are shortened", () => {
  const [, user] = groupingPrompt([{ title: "x".repeat(200), address: "a.com" }], []);
  expect(user?.content).toBe(`Tabs:\n1. ${"x".repeat(79)}… (a.com)`);
});

test("a request takes every short line, up to MAX_ITEMS", () => {
  const short = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => ({ title: `Tab ${i}`, address: "a.com" }));
  expect(itemsThatFit(short, [])).toBe(MAX_ITEMS);
});

test("long lines in a script that takes a token a character make a request take fewer", () => {
  const long = Array.from({ length: MAX_ITEMS }, () => ({
    title: "東".repeat(80),
    address: `example.jp/${"記".repeat(70)}`,
  }));
  const fit = itemsThatFit(long, []);
  expect(fit).toBeGreaterThan(10);
  expect(fit).toBeLessThan(MAX_ITEMS);
  const prompt = groupingPrompt(long.slice(0, fit), []);
  const tokens = prompt.reduce((sum, message) => sum + estimateTokens(message.content), 0);
  expect(fitsContext(tokens, maxTokensForGrouping(fit))).toBe(true);
});

test("the schema allows only the numbers in the prompt", () => {
  const schema = JSON.parse(groupingSchema(3));
  expect(schema.properties.groups.items.properties.tabs.items.enum).toEqual([1, 2, 3]);
  expect(schema.required).toEqual(["groups"]);
  expect(schema.properties.groups.maxItems).toBe(3);
});

test("the token limit grows with the tabs and stays capped", () => {
  expect(maxTokensForGrouping(10)).toBeGreaterThan(maxTokensForGrouping(2));
  expect(maxTokensForGrouping(1000)).toBe(MAX_OUTPUT_TOKENS);
  // A full request still has room for every tab in a group of its own.
  expect(maxTokensForGrouping(MAX_ITEMS)).toBe(64 + 32 * MAX_ITEMS);
});

test("a valid reply becomes groups of indexes from 0, without empty groups", () => {
  const reply = JSON.stringify({
    groups: [
      { name: " Cooking ", tabs: [1, 3] },
      { name: "Empty", tabs: [] },
      { name: "Code", tabs: [2] },
    ],
  });
  expect(parseGrouping(reply, 4)).toEqual([
    { name: "Cooking", items: [0, 2] },
    { name: "Code", items: [1] },
  ]);
});

test("a long name is shortened", () => {
  const [group] = parseGrouping(JSON.stringify({ groups: [{ name: "n".repeat(99), tabs: [1] }] }), 1) as {
    name: string;
  }[];
  expect(group?.name).toHaveLength(MAX_NAME_CHARS);
});

test.each([
  ["{ nope", "not JSON"],
  ["[]", "no groups"],
  ['{"groups":[{"name":"  ","tabs":[1]}]}', "a group without a name"],
  ['{"groups":[{"name":"A"}]}', "A has no tabs"],
  ['{"groups":[{"name":"A","tabs":[0]}]}', "unknown tab 0"],
  ['{"groups":[{"name":"A","tabs":[3]}]}', "unknown tab 3"],
  ['{"groups":[{"name":"A","tabs":[1.5]}]}', "unknown tab 1.5"],
])("rejects %s", (reply, problem) => {
  expect(parseGrouping(reply, 2)).toEqual({ problem });
});

test("a name matching an existing group as the prompt showed it comes back as the group's full title", () => {
  const long = "Research for the kitchen renovation and its budget";
  const [, user] = groupingPrompt([{ title: "Tiles", address: "a.com" }], [long]);
  const shown = user?.content.match(/^Existing groups: (.*)$/m)?.[1] ?? "";
  expect(shown).toHaveLength(MAX_NAME_CHARS);
  const reply = JSON.stringify({
    groups: [
      { name: shown.toUpperCase(), tabs: [1] },
      { name: "Other", tabs: [] },
    ],
  });
  expect(parseGrouping(reply, 1, [long, "Travel"])).toEqual([{ name: long, items: [0] }]);
});

test("shortening never splits a character made of two code units, such as an emoji", () => {
  const name = `${"a".repeat(38)}🍲🍲`;
  const [group] = parseGrouping(JSON.stringify({ groups: [{ name: `${name}x`, tabs: [1] }] }), 1) as { name: string }[];
  expect(group?.name).toBe(`${"a".repeat(38)}🍲…`);
});

test("a tab in two groups stays in the first, and a group left empty by that is dropped", () => {
  const reply = '{"groups":[{"name":"A","tabs":[1,2]},{"name":"B","tabs":[2,3]},{"name":"C","tabs":[1]}]}';
  expect(parseGrouping(reply, 3)).toEqual([
    { name: "A", items: [0, 1] },
    { name: "B", items: [2] },
  ]);
});

test("two existing groups that look the same once shortened both mean the first", () => {
  const first = `${"x".repeat(45)} budget`;
  const second = `${"x".repeat(45)} tiles`;
  const reply = JSON.stringify({ groups: [{ name: `${"x".repeat(39)}…`, tabs: [1] }] });
  expect(parseGrouping(reply, 1, [first, second])).toEqual([{ name: first, items: [0] }]);
});
