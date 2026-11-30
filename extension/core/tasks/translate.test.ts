import { expect, test } from "vitest";
import { batchPrompt, batchSchema, fitsBatch, MAX_BATCH_CHARS, parseBatch } from "./translate";

test("the batch prompt sends the texts as a JSON array and names the count", () => {
  const [system, user] = batchPrompt(["Un", "Deux"], "fr", "en");
  expect(system?.content).toContain("from French to English");
  expect(system?.content).toContain("exactly 2 strings");
  expect(user?.content).toBe('["Un","Deux"]');
  expect(batchPrompt(["Un"], undefined, "en")[0]?.content).toMatch(/^Translate to English\./);
});

test("the batch schema holds the reply to exactly as many strings as texts", () => {
  expect(JSON.parse(batchSchema(3)).properties.translations).toEqual({
    type: "array",
    minItems: 3,
    maxItems: 3,
    items: { type: "string" },
  });
});

test("parseBatch takes a reply with one translation per text, tidied", () => {
  expect(parseBatch('{"translations":[" One ","**Two**"]}', ["Un", "Deux"], "en")).toEqual(["One", "Two"]);
  // Asterisks the source had stay.
  expect(parseBatch('{"translations":["*Note*"]}', ["*Note*"], "en")).toEqual(["*Note*"]);
});

test("parseBatch turns down a reply that isn't JSON, has the wrong count or leaves a text empty", () => {
  expect(parseBatch('{"translations":["One"', ["Un"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":["One"]}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":["One",""]}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":["One",3]}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch("null", ["Un"], "en")).toBeUndefined();
});

test("fitsBatch takes up to 4 texts and a character budget, but always a first text", () => {
  expect(fitsBatch([], "x".repeat(MAX_BATCH_CHARS * 2))).toBe(true);
  expect(fitsBatch(["a", "b", "c"], "d")).toBe(true);
  expect(fitsBatch(["a", "b", "c", "d"], "e")).toBe(false);
  expect(fitsBatch(["x".repeat(MAX_BATCH_CHARS - 5)], "123456")).toBe(false);
});

test("parseBatch turns down a translation that drifted into another language's script", () => {
  expect(parseBatch('{"translations":["One","猫在睡觉"]}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":["猫在睡觉"]}', ["Le chat dort"], "zh")).toEqual(["猫在睡觉"]);
});
