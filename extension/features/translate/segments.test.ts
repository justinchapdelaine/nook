import { describe, expect, test } from "vitest";
import { joinPieces, MAX_PIECE_CHARS, paragraphs, piecesOf } from "./segments";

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

  test("a long block with tags is never cut inside a tag", () => {
    const sentence = "Le chat dort longtemps sur le canapé du salon. ";
    const text = `${sentence.repeat(7)}<a1>${sentence.repeat(3)}</a1>${sentence.repeat(6)}`.trim();
    const pieces = piecesOf(text, "fr", true);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.filter((p) => p.includes("<a1>"))).toHaveLength(1);
    expect(pieces.find((p) => p.includes("<a1>"))).toContain("</a1>");
  });

  test("a long block whose formatting can't be cut around is sent without its tags", () => {
    const sentence = "Le chat dort longtemps sur le canapé du salon. ";
    const pieces = piecesOf(`<b1>${sentence.repeat(40)}</b1> <a2>source</a2>`, "fr", true);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.some((p) => p.includes("<"))).toBe(false);
    // The page's own text that looks like tags is cut as usual, and kept.
    const literal = piecesOf(`Tapez <a1>x</a1> ici. ${sentence.repeat(40)}`, "fr");
    expect(literal.every((p) => p.length <= MAX_PIECE_CHARS)).toBe(true);
    expect(literal[0]).toContain("<a1>x</a1>");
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

test("paragraphs keeps the line breaks between paragraphs as their own parts", () => {
  expect(paragraphs("Un.\n\nDeux.\nTrois.")).toEqual(["Un.", "\n\n", "Deux.", "\n", "Trois."]);
  expect(paragraphs("Un seul.")).toEqual(["Un seul."]);
});
