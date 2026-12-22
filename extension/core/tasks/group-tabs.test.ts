import { beforeEach, expect, test, vi } from "vitest";
import { EMBEDDER } from "../models";
import type { GenerateRequest } from "../runtime/protocol";
import {
  groupByTopic,
  MAX_NAME_CHARS,
  MAX_NAMING_TOKENS,
  NAMING_SCHEMA,
  namingPrompt,
  parseName,
  tabText,
} from "./group-tabs";
import { embed, generate, TaskError } from "./host";

vi.mock("./host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./host")>()),
  embed: vi.fn(),
  generate: vi.fn(),
}));

const TOPICS = ["trip", "code", "food"];
const items = (...titles: string[]) => titles.map((title) => ({ title, address: "a.com" }));
/** The titles named in each naming request, and its temperature. */
let asked: { titles: string[]; temperature: number }[];
let answer: (titles: string[], temperature: number) => string;

beforeEach(() => {
  asked = [];
  // A tab's vector is the topic word in its title; one with none points away from all the others.
  let alone = TOPICS.length;
  vi.mocked(embed).mockImplementation(async (texts) =>
    texts.map((text) => {
      const topic = TOPICS.findIndex((word) => text.includes(word));
      return Array.from({ length: 20 }, (_, i) => (i === (topic < 0 ? alone : topic) ? 1 : 0)).map((x, _, all) => {
        if (all.indexOf(1) >= TOPICS.length) alone++;
        return x;
      });
    }),
  );
  answer = (titles) => JSON.stringify({ name: `${titles[0]} group` });
  vi.mocked(generate).mockImplementation((request: GenerateRequest) => {
    const titles = (request.messages[1]?.content ?? "").split("\n").map((line) => line.slice(2));
    asked.push({ titles, temperature: request.temperature });
    const text = answer(titles, request.temperature);
    return { result: Promise.resolve({ text, finishReason: "stop" as const }), cancel() {} };
  });
});

test("a tab's text is the instruction, its title and its address", () => {
  expect(tabText({ title: " Lisbon\n hotels ", address: "example.com/stay" })).toBe(
    `${EMBEDDER.instruction}Lisbon hotels example.com/stay`,
  );
});

test("long titles and addresses are cut so the text always fits the model, without splitting a character", () => {
  const text = tabText({ title: "x".repeat(500), address: `a.com/${"y".repeat(500)}` });
  expect(text.slice(EMBEDDER.instruction.length)).toBe(`${"x".repeat(120)} a.com/${"y".repeat(74)}`);
  for (const char of ["東", "é", "🍲"]) {
    const tab = tabText({ title: char.repeat(500), address: char.repeat(500) }).slice(EMBEDDER.instruction.length);
    // At worst a token a byte, beside the instruction and the tokens around the text.
    expect(new TextEncoder().encode(tab).length).toBeLessThan(EMBEDDER.maxTokens - 20);
    expect(new Set(tab)).toEqual(new Set([char, " "]));
  }
});

test("tabs that are alike become a group, named on its own, and a tab like no other is left out", async () => {
  const groups = await groupByTopic(items("trip 1", "code 1", "trip 2", "news", "code 2"), [], { family: "f" });
  expect(groups).toEqual([
    { name: "trip 1 group", items: [0, 2] },
    { name: "code 1 group", items: [1, 4] },
  ]);
  expect(asked).toEqual([
    { titles: ["trip 1", "trip 2"], temperature: 0 },
    { titles: ["code 1", "code 2"], temperature: 0 },
  ]);
  expect(vi.mocked(generate).mock.lastCall?.[0]).toMatchObject({
    family: "f",
    priority: "user",
    maxTokens: MAX_NAMING_TOKENS,
    jsonSchema: NAMING_SCHEMA,
  });
});

test("a tab like those in an existing group joins it, with no name asked for", async () => {
  const existing = [items("food 1"), items("trip 1", "trip 2")];
  expect(await groupByTopic(items("trip 3", "news"), existing, { family: "f" })).toEqual([{ existing: 1, items: [0] }]);
  expect(asked).toEqual([]);
});

test("a name that doesn't check out is asked for again, with some randomness", async () => {
  answer = (_titles, temperature) => (temperature === 0 ? '{"name":"Tri' : '{"name":"Trip"}');
  expect(await groupByTopic(items("trip 1", "trip 2"), [], { family: "f" })).toEqual([{ name: "Trip", items: [0, 1] }]);
  expect(asked.map((each) => each.temperature)).toEqual([0, 0.7]);
});

test("a group that gets no name in two tries is left out, and the others stay", async () => {
  answer = (titles) => (titles[0]?.startsWith("trip") ? "{}" : '{"name":"Code"}');
  const groups = await groupByTopic(items("trip 1", "trip 2", "code 1", "code 2"), [], { family: "f" });
  expect(groups).toEqual([{ name: "Code", items: [2, 3] }]);
});

test("a host failure is passed on", async () => {
  vi.mocked(embed).mockRejectedValueOnce(new TaskError("missing", "not-downloaded"));
  await expect(groupByTopic(items("trip 1", "trip 2"), [], { family: "f" })).rejects.toMatchObject({
    reason: "not-downloaded",
  });
});

test("when naming fails part-way, the groups found so far stand, and tabs still join existing ones", async () => {
  answer = (titles) => {
    if (titles[0]?.startsWith("code")) throw new TaskError("Device lost");
    return '{"name":"Trip"}';
  };
  const tabs = items("trip 1", "trip 2", "code 1", "code 2", "news 1", "news 2", "food 2");
  const groups = await groupByTopic(tabs, [[], items("food 1")], { family: "f" });
  expect(groups).toEqual([
    { name: "Trip", items: [0, 1] },
    { existing: 1, items: [6] },
  ]);
  expect(asked).toHaveLength(2);
  // With no name at all, a tab that joins an existing group isn't enough: the caller can still group every tab by site.
  await expect(groupByTopic(items("code 1", "code 2", "food 2"), [items("food 1")], { family: "f" })).rejects.toThrow(
    "Device lost",
  );
});

test("the naming prompt lists the first titles, shortened, one a line", () => {
  expect(namingPrompt(["Hotels\nin Lisbon", ""])[1]?.content).toBe("- Hotels in Lisbon\n- Untitled");
  const lines = namingPrompt(Array.from({ length: 50 }, () => "x".repeat(200)))[1]?.content.split("\n");
  expect(lines).toHaveLength(20);
  expect(lines?.[0]).toBe(`- ${"x".repeat(80)}`);
});

test("a reply counts only with a name in it, which comes back on one line and not too long", () => {
  expect(parseName('{"name":" Lisbon\\n trip "}')).toBe("Lisbon trip");
  expect(parseName(JSON.stringify({ name: "n".repeat(99) }))).toHaveLength(MAX_NAME_CHARS);
  for (const reply of ['{"name":" "}', '{"name":["Trip"]}', '{"name":"Trip', "null", "[]"])
    expect(parseName(reply)).toBeUndefined();
});
