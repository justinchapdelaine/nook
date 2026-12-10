import { expect, test } from "vitest";
import { CONTEXT_WINDOW } from "../models";
import { estimateTokens, fitsContext } from "./budget";

test("estimateTokens counts two ASCII characters, one other character or half an emoji as a token", () => {
  expect(estimateTokens("abcdef")).toBe(3);
  expect(estimateTokens("東京")).toBe(2);
  expect(estimateTokens("🙂")).toBe(2);
});

test("fitsContext leaves a margin below the context window", () => {
  expect(fitsContext(100, 1000)).toBe(true);
  expect(fitsContext(CONTEXT_WINDOW - 1000, 1000)).toBe(false);
});
