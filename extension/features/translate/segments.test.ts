import { describe, expect, test } from "vitest";
import { fitsBatch, joinPieces, MAX_BATCH_CHARS, MAX_PIECE_CHARS, paragraphs, piecesOf } from "./segments";

describe("piecesOf", () => {
  test("a short block is one piece", () => {
    expect(piecesOf("Une phrase. Une autre.")).toEqual(["Une phrase. Une autre."]);
  });

  test("a long block is cut at sentence boundaries, keeping short sentences together", () => {
    const sentence = "Le chat dort longtemps sur le canapé du salon. ";
    const text = sentence.repeat(20).trim();
    const pieces = piecesOf(text, "fr");
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
      expect(piece).toMatch(/^Le chat.*salon\.$/);
    }
    expect(pieces.join(" ")).toBe(text);
  });

  test("a sentence longer than a piece stays whole", () => {
    const long = `${"mot ".repeat(150)}fin.`;
    expect(piecesOf(`${long} Court.`)).toEqual([long, "Court."]);
  });
});

test("joinPieces puts a space between pieces except in Japanese and Chinese", () => {
  expect(joinPieces(["One.", "Two."], "en")).toBe("One. Two.");
  expect(joinPieces(["一。", "二。"], "ja")).toBe("一。二。");
});

test("fitsBatch takes up to 4 texts and a character budget, but always a first text", () => {
  expect(fitsBatch([], "x".repeat(MAX_BATCH_CHARS * 2))).toBe(true);
  expect(fitsBatch(["a", "b", "c"], "d")).toBe(true);
  expect(fitsBatch(["a", "b", "c", "d"], "e")).toBe(false);
  expect(fitsBatch(["x".repeat(MAX_BATCH_CHARS - 5)], "123456")).toBe(false);
});

test("paragraphs keeps the line breaks between paragraphs as their own parts", () => {
  expect(paragraphs("Un.\n\nDeux.\nTrois.")).toEqual(["Un.", "\n\n", "Deux.", "\n", "Trois."]);
  expect(paragraphs("Un seul.")).toEqual(["Un seul."]);
});
