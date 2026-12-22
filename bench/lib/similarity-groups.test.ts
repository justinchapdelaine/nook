import { describe, expect, it } from "vitest";
import { NEW_WINDOWS, WINDOWS } from "./fixtures";
import { keyPartition } from "./grouping-quality";
import { namingPrompt, parseNames, similarityGroups, tabTexts } from "./similarity-groups";

describe("tabTexts", () => {
  it("is the instruction, the title and the address, without tracking or private parameters", () => {
    expect(tabTexts([{ title: "Lisbon  hotels", url: "https://www.example.com/stay?q=lisbon&token=abc" }])).toEqual([
      "Instruct: Identify the topic of the browser tab\nQuery: Lisbon hotels example.com/stay?q=lisbon",
    ]);
  });

  it("cuts long titles and addresses, so a text fits the model library", () => {
    const [text] = tabTexts([{ title: "京".repeat(500), url: `https://example.com/${"a".repeat(500)}` }]);
    expect([...(text ?? "")].length).toBeLessThan(270);
    expect([...(text ?? "")].filter((c) => c === "京")).toHaveLength(120);
  });

  it("gives one text for every tab of every window", () => {
    for (const window of [...WINDOWS, ...NEW_WINDOWS]) expect(tabTexts(window.tabs)).toHaveLength(window.tabs.length);
  });
});

it("the new windows have ids of their own and no topic of one tab", () => {
  const ids = [...WINDOWS, ...NEW_WINDOWS].map((window) => window.id);
  expect(new Set(ids).size).toBe(11);
  for (const window of NEW_WINDOWS) for (const group of keyPartition(window)) expect(group.length).toBeGreaterThan(1);
});

it("similarityGroups leaves out tabs that are close to no other", () => {
  const distances = [
    [0, 0.1, 0.9],
    [0.1, 0, 0.9],
    [0.9, 0.9, 0],
  ];
  expect(similarityGroups(distances, { linkage: "average", cutoff: 0.24 })).toEqual([[0, 1]]);
});

describe("naming", () => {
  it("lists each group's titles", () => {
    const prompt = namingPrompt([["Hotels", "Flights"], ["Tiles"]]);
    expect(prompt[1]?.content).toBe("Group 1:\n- Hotels\n- Flights\n\nGroup 2:\n- Tiles");
  });

  it("takes a reply only with one name per group", () => {
    expect(parseNames('{"names":["Trip","Kitchen"]}', 2)).toEqual(["Trip", "Kitchen"]);
    expect(parseNames('{"names":["Trip"]}', 2)).toBeNull();
    expect(parseNames('{"names":["Trip"', 1)).toBeNull();
    expect(parseNames("null", 1)).toBeNull();
  });
});
