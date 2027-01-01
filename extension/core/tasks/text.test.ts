import { expect, test } from "vitest";
import { hasWords } from "./text";

test("a web address isn't words, with or without accents, but text written right after one is", () => {
  expect(hasWords("https://example.com/page")).toBe(false);
  expect(hasWords("https://bücher.de/größe")).toBe(false);
  expect(hasWords("https://пример.рф")).toBe(false);
  expect(hasWords("https://example.comをご覧ください")).toBe(true);
  expect(hasWords("Voir https://bücher.de")).toBe(true);
  expect(hasWords("https://example.com에서")).toBe(true);
  expect(hasWords("https://한글.kr/안내")).toBe(false);
});
