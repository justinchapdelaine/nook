import { describe, expect, it } from "vitest";
import { groupingPrompt } from "../../extension/core/tasks/group-tabs";
import { NEW_WINDOWS, WINDOWS } from "./fixtures";
import { keyPartition } from "./grouping-quality";
import { joinSameNames, namingPrompt, parseName, similarityGroups, tabTexts } from "./similarity-groups";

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
  it("lists the group's titles", () => {
    expect(namingPrompt(["Hotels", "Flights"])[1]?.content).toBe("- Hotels\n- Flights");
  });

  it("uses the rule for names in Nook's grouping prompt", () => {
    const rule = /in one to three words for what its tabs are about, such as [^,]+, not for the website they are on\./;
    const shipped = groupingPrompt([], [])[0]?.content.match(rule)?.[0];
    expect(shipped).toBeTruthy();
    expect(namingPrompt([])[0]?.content).toContain(shipped);
  });

  it("takes a reply only with a name in it", () => {
    expect(parseName('{"name":" Trip "}')).toBe("Trip");
    for (const reply of ['{"name":" "}', '{"name":["Trip"]}', '{"name":"Trip', "null"])
      expect(parseName(reply)).toBeNull();
  });

  it("joins groups with the same name, whatever the capitals", () => {
    expect(
      joinSameNames([
        { name: "Kitchen", tabs: [0, 1] },
        { name: "Trip", tabs: [2, 3] },
        { name: "kitchen", tabs: [4, 5] },
      ]),
    ).toEqual([
      { name: "Kitchen", tabs: [0, 1, 4, 5] },
      { name: "Trip", tabs: [2, 3] },
    ]);
  });
});
