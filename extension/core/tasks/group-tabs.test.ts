import { expect, test } from "vitest";
import { groupingPrompt, groupingSchema, MAX_NAME_CHARS, maxTokensForGrouping, parseGrouping } from "./group-tabs";

test("the prompt numbers each tab, shows a site's tabs on one line, and names existing groups", () => {
  const [system, user] = groupingPrompt(
    [
      { titles: ["Lentil soup\nrecipe"], site: "bbcgoodfood.com" },
      { titles: ["PR #1", "PR #2", "Issues", "Wiki"], site: "github.com" },
      { titles: [""], site: "example.org" },
    ],
    ["Travel", "  "],
  );
  expect(system?.content).toContain("exactly one group");
  expect(user?.content).toBe(
    [
      "Existing groups: Travel",
      "",
      "Tabs:",
      "1. Lentil soup recipe (bbcgoodfood.com)",
      "2. PR #1; PR #2; Issues; … (github.com, 4 tabs)",
      "3. Untitled (example.org)",
    ].join("\n"),
  );
});

test("long titles are shortened", () => {
  const [, user] = groupingPrompt([{ titles: ["x".repeat(200)], site: "a.com" }], []);
  expect(user?.content).toBe(`Tabs:\n1. ${"x".repeat(79)}… (a.com)`);
});

test("a single tab's line shows the path of its address after the site, shortened", () => {
  const [, user] = groupingPrompt(
    [
      { titles: ["Lisbon"], site: "wikipedia.org", path: "/wiki/Lisbon" },
      { titles: ["Doc"], site: "google.com", path: `/document/d/${"a".repeat(80)}` },
    ],
    [],
  );
  expect(user?.content).toBe(
    `Tabs:\n1. Lisbon (wikipedia.org/wiki/Lisbon)\n2. Doc (google.com/document/d/${"a".repeat(47)}…)`,
  );
});

test("the schema allows only the numbers in the prompt", () => {
  const schema = JSON.parse(groupingSchema(3));
  expect(schema.properties.groups.items.properties.tabs.items.enum).toEqual([1, 2, 3]);
  expect(schema.required).toEqual(["groups"]);
  expect(schema.properties.groups.maxItems).toBe(3);
});

test("the token limit grows with the tabs and stays capped", () => {
  expect(maxTokensForGrouping(10)).toBeGreaterThan(maxTokensForGrouping(2));
  expect(maxTokensForGrouping(1000)).toBe(3072);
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
  const [, user] = groupingPrompt([{ titles: ["Tiles"], site: "a.com" }], [long]);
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
