import { describe, expect, it } from "vitest";
import { groupingPrompt } from "../../extension/core/tasks/group-tabs";
import type { TestWindow } from "./fixtures";
import { WINDOWS } from "./fixtures";
import type { GroupingReply, GroupingRequest, Variant } from "./grouping-quality";
import {
  applyVariant,
  consistency,
  copiesTitle,
  exactGroups,
  groupWindow,
  keyPartition,
  namesSite,
  pairScore,
  parsePerTab,
  plannedGroups,
  prepareTabs,
  scoreVariant,
  tabOrder,
  VARIANTS,
} from "./grouping-quality";

const reply = (text: string, finishReason = "stop"): GroupingReply => ({
  text,
  finishReason,
  totalMs: 100,
  completionTokens: 50,
});

/** The window each request is about, found from the prompt's tab lines. */
function windowFor(request: GroupingRequest): TestWindow {
  const user = request.messages.at(-1)?.content ?? "";
  const found = WINDOWS.find((w) => w.tabs.every((tab) => user.includes(tab.title.slice(0, 20))));
  if (!found) throw new Error("no window matches the prompt");
  return found;
}

/** A model that knows the key: it reads each line's title and puts it under its topic. */
async function perfect(request: GroupingRequest): Promise<GroupingReply> {
  const window = windowFor(request);
  const lines = (request.messages.at(-1)?.content ?? "").split("\n").filter((line) => /^\d+\. /.test(line));
  const groups = new Map<string, number[]>();
  for (const line of lines) {
    const n = Number(line.slice(0, line.indexOf(".")));
    const tab = window.tabs.find((t) => line.includes(t.title.slice(0, 40)));
    const topic = tab?.topic ?? `alone ${n}`;
    groups.set(topic, [...(groups.get(topic) ?? []), n]);
  }
  return reply(JSON.stringify({ groups: [...groups].map(([name, tabs]) => ({ name, tabs })) }));
}

describe("the windows", () => {
  it("are five windows of 15 to 25 tabs, each with several topics and no topic of one tab", () => {
    expect(WINDOWS).toHaveLength(5);
    for (const window of WINDOWS) {
      expect(window.tabs.length).toBeGreaterThanOrEqual(15);
      expect(window.tabs.length).toBeLessThanOrEqual(25);
      const key = keyPartition(window);
      expect(key.length).toBeGreaterThanOrEqual(3);
      for (const group of key) expect(group.length).toBeGreaterThanOrEqual(2);
      for (const tab of window.tabs) expect(() => new URL(tab.url)).not.toThrow();
    }
  });
});

describe("variants", () => {
  it("change only the system message of the shipped prompt", () => {
    // The real prompt, so a change to its wording that a variant relies on fails here.
    const shipped = groupingPrompt([{ title: "Lisbon - Wikipedia", address: "en.wikipedia.org/wiki/Lisbon" }], []);
    expect(applyVariant(VARIANTS[0] as Variant, shipped)).toEqual(shipped);
    // Each edit throws when the shipped prompt no longer has its sentence.
    for (const variant of VARIANTS.slice(1)) expect(applyVariant(variant, shipped)[1]).toEqual(shipped[1]);
    const reworded = [{ role: "system" as const, content: "Group tabs." }, ...shipped.slice(1)];
    for (const variant of VARIANTS.slice(1)) expect(() => applyVariant(variant, reworded)).toThrow(/no longer says/);
    const both = applyVariant(VARIANTS.find((v) => v.id === "plainNamesMerge") as Variant, shipped)[0]?.content;
    expect(both).toContain("label a folder");
    expect(both).toContain("last resort");
  });
});

describe("tabOrder", () => {
  it("keeps the fixture order for the first run and shuffles the same way every time after", () => {
    expect(tabOrder(5, 0)).toEqual([0, 1, 2, 3, 4]);
    expect(tabOrder(20, 1)).toEqual(tabOrder(20, 1));
    expect(tabOrder(20, 1)).not.toEqual(tabOrder(20, 2));
    expect(tabOrder(20, 2).toSorted((a, b) => a - b)).toEqual(tabOrder(20, 0));
  });
});

describe("pairScore", () => {
  it("is 1 for the key itself and drops for merges and splits", () => {
    const key = [
      [0, 1, 2],
      [3, 4],
    ];
    expect(pairScore(key, key)).toEqual({ precision: 1, recall: 1, f1: 1 });
    // Everything in one group: every key pair found, but most grouped pairs wrong.
    const merged = pairScore([[0, 1, 2, 3, 4]], key);
    expect(merged.recall).toBe(1);
    expect(merged.precision).toBeCloseTo(4 / 10);
    // A topic split in two: what is grouped is right, but pairs are missed.
    const split = pairScore(
      [
        [0, 1],
        [3, 4],
      ],
      key,
    );
    expect(split.precision).toBe(1);
    expect(split.recall).toBeCloseTo(2 / 4);
    expect(pairScore([], key).f1).toBe(0);
    expect(pairScore([], []).f1).toBe(1);
  });

  it("counts exact groups and agreement between runs", () => {
    const key = [
      [0, 1],
      [2, 3],
    ];
    expect(
      exactGroups(
        [
          [0, 1],
          [2, 3, 4],
        ],
        key,
      ),
    ).toBe(1);
    expect(consistency([key, key])).toBe(1);
    expect(consistency([key])).toBeNull();
  });
});

describe("name checks", () => {
  const tabs = [
    { title: "Staples Next-Day Shipping | Staples.ca", url: "https://www.staples.ca/pages/next-day", topic: null },
    { title: "Pixelmoth - Twitch", url: "https://www.twitch.tv/pixelmoth", topic: null },
    { title: "Lisbon - Wikipedia", url: "https://en.wikipedia.org/wiki/Lisbon", topic: null },
    { title: "pixelmoth | Linktree", url: "https://linktr.ee/pixelmoth", topic: null },
    { title: "Travel advice", url: "https://travel.gc.ca/destinations/portugal", topic: null },
  ];

  it("flags names after a site and names copied from a title", () => {
    expect(namesSite("Twitch streams", tabs)).toBe(true);
    expect(namesSite("Wikipedia Main", tabs)).toBe(true);
    expect(namesSite("Pixelmoth", tabs)).toBe(false);
    expect(namesSite("Linktree links", tabs)).toBe(true);
    expect(namesSite("GC advice", tabs)).toBe(false);
    expect(copiesTitle("Staples Next-Day Shipping", tabs)).toBe(true);
    expect(copiesTitle("Next-Day", tabs)).toBe(false);
    expect(copiesTitle("Home office shopping", tabs)).toBe(false);
  });
});

describe("groupWindow", () => {
  const window = WINDOWS[0] as TestWindow;
  const shipped = VARIANTS[0] as Variant;

  it("sends the shipped prompt and schema, and maps numbers back to fixture tabs", async () => {
    const order = tabOrder(window.tabs.length, 1);
    let sent: GroupingRequest | undefined;
    const result = await groupWindow(window, shipped, order, async (request) => {
      sent = request;
      return reply('{"groups":[{"name":"First two","tabs":[1,2]},{"name":"Alone","tabs":[3]}]}');
    });
    expect(sent?.messages[1]?.content).toContain("Tabs:\n1. ");
    expect(JSON.parse(sent?.jsonSchema ?? "{}").properties.groups.maxItems).toBe(window.tabs.length);
    // A lone tab makes no group, as in Nook.
    expect(result.groups).toEqual([{ name: "First two", tabs: order.slice(0, 2).toSorted((a, b) => a - b) }]);
  });

  it("reports replies that don't check out", async () => {
    const cut = await groupWindow(window, shipped, [0, 1, 2], async () => reply('{"groups":[', "length"));
    expect(cut).toMatchObject({ groups: null, problem: "cut off at the length limit" });
    const bad = await groupWindow(window, shipped, [0, 1, 2], async () =>
      reply('{"groups":[{"name":"A","tabs":[9]}]}'),
    );
    expect(bad.problem).toBe("unknown tab 9");
  });
});

describe("plannedGroups", () => {
  const prepared = prepareTabs(
    ["a", "b", "c", "d", "e", "f"].map((title) => ({ title, url: `https://${title}.example/` })),
  );

  it("joins groups with the same name, whatever the capitals, with their tabs in order", () => {
    const topics = [
      { name: "Kitchen", items: [0, 5] },
      { name: "Trip", items: [1, 4] },
      { name: "kitchen", items: [2, 3] },
    ];
    expect(plannedGroups(prepared, topics)).toEqual([
      { name: "Kitchen", tabs: [0, 2, 3, 5] },
      { name: "Trip", tabs: [1, 4] },
    ]);
  });
});

describe("scoreVariant", () => {
  it("scores a model that knows the key as perfect, in every order", async () => {
    const result = await scoreVariant(VARIANTS[0] as Variant, 3, perfect);
    expect(result.summary).toMatchObject({ f1: 1, consistency: 1, valid: "15/15", siteNames: expect.any(String) });
    const [done, total] = result.summary.exactKeyGroups.split("/");
    expect(done).toBe(total);
  });

  it("counts failed replies and keeps going", async () => {
    let calls = 0;
    const result = await scoreVariant(VARIANTS[1] as Variant, 2, async (request) => {
      calls++;
      if (calls === 1) throw new Error("host gone");
      return calls === 2 ? reply("not json") : perfect(request);
    });
    expect(result.summary.valid).toBe("8/10");
    expect(result.summary.f1).toBe(1);
    expect(result.summary.f1AllRuns).toBeCloseTo(0.8);
    const trip = result.windows.trip as { f1: unknown[]; groups: unknown[]; problems: { problem: string }[] };
    expect(trip.f1).toEqual([null, null]);
    expect(trip.groups).toEqual([null, null]);
    const work = result.windows.work as { groups: unknown[] };
    expect(work.groups).toEqual([3, 3]);
    expect(trip.problems.map((p) => p.problem)).toEqual(["Error: host gone", "not JSON"]);
  });
});

describe("the per-tab format", () => {
  it("groups tabs with the same topic and leaves Other tabs out", () => {
    const reply = JSON.stringify({ topics: ["Lisbon trip", "Other", "lisbon trip ", "Shoes", "Shoes"] });
    expect(parsePerTab(reply, "stop", 5)).toEqual([
      { name: "Lisbon trip", items: [0, 2] },
      { name: "Shoes", items: [3, 4] },
    ]);
    expect(parsePerTab('{"topics":["Others.","Misc","A","A"]}', "stop", 4)).toEqual([{ name: "A", items: [2, 3] }]);
    expect(parsePerTab('{"topics":["A"]}', "stop", 2)).toEqual({ problem: "not one topic per tab" });
    expect(parsePerTab('{"topics":[', "length", 2)).toEqual({ problem: "cut off at the length limit" });
  });

  it("asks for exactly one topic per tab and scores a model that knows the key as perfect", async () => {
    const perTab = VARIANTS.find((v) => v.id === "perTab") as Variant;
    const result = await scoreVariant(perTab, 2, async (request) => {
      expect(request.messages[0]?.content).toContain('{"topics":');
      const schema = JSON.parse(request.jsonSchema).properties.topics;
      expect(schema.minItems).toBe(schema.maxItems);
      const window = windowFor(request);
      const lines = (request.messages.at(-1)?.content ?? "").split("\n").filter((line) => /^\d+\. /.test(line));
      const topics = lines.map(
        (line) => window.tabs.find((t) => line.includes(t.title.slice(0, 40)))?.topic ?? "Other",
      );
      return reply(JSON.stringify({ topics }));
    });
    expect(result.summary).toMatchObject({ f1: 1, consistency: 1, valid: "10/10" });
  });
});
