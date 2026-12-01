import { expect, test } from "vitest";
import { batchPrompt, batchSchema, fitsBatch, MAX_BATCH_CHARS, misaligned, parseBatch } from "./translate";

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

test("misaligned catches a text spread over the next one's place, or handed back as it was", () => {
  const necrology =
    "Nécrologie : 29 novembre : Luigi Camedda · 28 novembre : DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love";
  const footer = "Éphéméride détaillée du 30 novembre";
  // What a small model did on Wikipedia: the first text cut short, the rest of it put in the footer's place.
  expect(
    misaligned(
      [
        "Obituary: November 29th",
        "DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love",
      ],
      [necrology, footer],
    ),
  ).toBe(true);
  expect(
    misaligned(
      ["The cat sleeps", "début de la guerre d'Hiver entre la Finlande et l'Union soviétique."],
      ["Le chat dort", "début de la guerre d'Hiver entre la Finlande et l'Union soviétique."],
    ),
  ).toBe(true);
});

test("misaligned lets through translations of usual lengths, short names and languages that write shorter", () => {
  expect(
    misaligned(
      [
        "Obituary: November 29: Luigi Camedda · November 28: DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love",
        "Detailed ephemeris for November 30",
      ],
      [
        "Nécrologie : 29 novembre : Luigi Camedda · 28 novembre : DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love",
        "Éphéméride détaillée du 30 novembre",
      ],
    ),
  ).toBe(false);
  expect(misaligned(["Edit", "DJ Chabin", "Archives"], ["Modifier", "DJ Chabin", "Archives"])).toBe(false);
  expect(misaligned(["猫在沙发上睡觉。", "编辑"], ["Le chat dort sur le canapé depuis ce matin.", "Modifier"])).toBe(
    false,
  );
});

test("misaligned doesn't take a list of names handed back as it was for a misplaced translation", () => {
  const names = "Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen";
  expect(misaligned([names, "The cat sleeps"], [names, "Le chat dort"])).toBe(false);
});
