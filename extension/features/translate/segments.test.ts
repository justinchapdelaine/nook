import { describe, expect, test } from "vitest";
import { MAX_INPUT_CHARS } from "../../core/tasks/translate";
import { joinPieces, linesFrom, MAX_PIECE_CHARS, paragraphs, passagesOf, piecesOf } from "./segments";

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
    const long = `${"mot ".repeat(150)}terminé.`;
    expect(piecesOf(`${long} Court.`)).toEqual([long, "Court."]);
  });
});

describe("piecesOf at a full stop that may not end the sentence", () => {
  const filler = "Le chat dort longtemps sur le canapé du salon. ";

  test.each([
    ["fr", "Selon A. Westenholz, par bien des aspects, Sargon innove."],
    ["fr", "Sa candidature, proposée par son ami C. S. Lewis, est rejetée."],
    ["de", "Das Parlament stimmte am 16. März über den Erlass ab."],
    ["de", "Das Festival fand vom 10.–12. März in Berlin statt."],
    ["de", "Es brannte in der Nacht vom 14./15. März in Berlin."],
    ["pl", "Uczył się u niego prof. Krawczyk z Warszawy."],
    ["en", "They met in the U.S. Senate before the vote."],
  ])("keeps a sentence whole (%s: %s)", (lang, sentence) => {
    // At every place the sentence can have around the limit.
    for (let pad = 0; pad < 60; pad++) {
      const text = `${"x".repeat(pad)} ${filler.repeat(7)}${sentence} ${filler.repeat(6)}`.trim();
      const pieces = piecesOf(text, lang);
      expect(pieces.length).toBeGreaterThan(1);
      expect(pieces.some((piece) => piece.includes(sentence))).toBe(true);
      expect(pieces.join(" ")).toBe(text);
    }
  });

  test("goes past the usual length for a sure end, but no more than twice", () => {
    const long = (length: number) => `${"mot ".repeat(length / 4)}terminé.`;
    expect(piecesOf(`Selon A. Westenholz ${long(480)} Après.`, "fr")).toEqual([
      `Selon A. Westenholz ${long(480)}`,
      "Après.",
    ]);
    // A list of references with no sure end is still cut; its last piece runs to the end of the text.
    const references = "Dupont, J. Paris, éd. Seuil, t. II. ".repeat(60).trim();
    const pieces = piecesOf(references, "fr");
    expect(pieces.join(" ")).toBe(references);
    for (const piece of pieces.slice(0, -1)) expect(piece.length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
    expect(pieces.at(-1)?.length).toBeLessThanOrEqual(2 * MAX_PIECE_CHARS);
  });

  test("reads the word before the full stop without its tags, and never cuts inside one", () => {
    const text = `${filler.repeat(8)}Selon <b1>A.</b1> <a2>Westenholz</a2>, Sargon innove. ${filler.repeat(6)}`.trim();
    const pieces = piecesOf(text, "fr", true);
    expect(pieces.find((piece) => piece.includes("<b1>"))).toContain("<a2>Westenholz</a2>, Sargon innove.");
  });

  test.each([
    ["ko", "이것은 문장입니다. "],
    ["vi", "Con mèo ngủ rất lâu trên ghế. "],
    ["fr", "Un chat dort longtemps « ici »12. "],
  ])("a sentence that ends in a short word (%s) or a footnote is a sure end", (lang, sentence) => {
    const text = `${sentence.repeat(20)}Selon A. Westenholz, il dort. ${sentence.repeat(20)}`.trim();
    for (const piece of piecesOf(text, lang)) expect(piece.length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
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

describe("passagesOf and linesFrom", () => {
  const line = (source: string, apart = false) => ({ source, format: undefined, apart });

  test("neighbouring lines go together, up to a blank line or a piece's length", () => {
    const long = `${"mot ".repeat(98)}fin.`;
    const lines = [line("Un"), line("Deux"), line("Trois", true), line(long), line("Quatre")];
    expect(passagesOf(lines, "fr")).toEqual([
      { lines: ["Un", "Deux"], line: 0 },
      { lines: ["Trois"], line: 2 },
      { lines: [long], line: 3 },
      { lines: ["Quatre"], line: 4 },
    ]);
  });

  test("a full piece ends where a sentence does, and running text isn't cut inside one", () => {
    const wrapped = "mot ".repeat(17).trim();
    const lines = [...Array(3).fill(wrapped), `${wrapped}.`, ...Array(4).fill(wrapped)].map((text) => line(text));
    expect(passagesOf(lines, "fr").map((p) => p.lines.length)).toEqual([4, 4]);
    const running = Array.from({ length: 10 }, () => line(`${wrapped}. Le ${wrapped}`));
    expect(passagesOf(running.slice(0, 5), "fr")).toHaveLength(1);
  });

  test("line breaks count towards the longest text a request takes", () => {
    const lines = Array.from({ length: 240 }, () => line("一。二三四"));
    for (const { lines: sources } of passagesOf(lines, "zh"))
      expect(sources.join("\n").length).toBeLessThanOrEqual(MAX_INPUT_CHARS);
    const running = Array.from({ length: 240 }, () => line("一二。三四"));
    for (const { lines: sources } of passagesOf(running, "zh"))
      expect(sources.join("\n").length).toBeLessThanOrEqual(MAX_INPUT_CHARS);
  });

  test("a long line is cut at sentences, and its pieces make one line again", () => {
    const sentence = "Le chat dort longtemps sur le canapé du salon. ";
    const lines = [line("Un"), line(sentence.repeat(20).trim()), line("Fin")];
    const passages = passagesOf(lines, "fr");
    expect(passages.map((p) => p.line)).toEqual([0, 1, 1, 1, 2]);
    expect(linesFrom(passages, 3, "en")).toEqual(lines.map((l) => l.source));
  });

  test("a line whose own text looks like a tag goes alone", () => {
    expect(passagesOf([line("Un"), line("Tapez <b1>"), line("Deux")]).map((p) => p.lines)).toEqual([
      ["Un"],
      ["Tapez <b1>"],
      ["Deux"],
    ]);
  });
});
