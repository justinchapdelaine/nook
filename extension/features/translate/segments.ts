// How text is cut up for translation: a block into pieces, of whole lines or,
// for a long line, cut at sentence boundaries, and a selection into paragraphs. Pure functions, so they run
// in Node.
import { flatten } from "../../core/tasks/budget";
import { endsBetween, runsOn } from "../../core/tasks/lines";
import { looksLikeTags, openTags, stripTags } from "../../core/tasks/tags";
import { MAX_INPUT_CHARS } from "../../core/tasks/translate";
import type { Line } from "./blocks";

/** A block longer than this is split at sentence boundaries into pieces up to this long. */
export const MAX_PIECE_CHARS = 400;

/** Languages written without spaces between sentences. */
const NO_SPACES = new Set(["ja", "zh"]);

const segmenters = new Map<string | undefined, Intl.Segmenter>();
const segmenter = (lang: string | undefined) => {
  const known = segmenters.get(lang);
  if (known) return known;
  const made = new Intl.Segmenter(lang, { granularity: "sentence" });
  segmenters.set(lang, made);
  return made;
};

/**
 * Cuts a block's text into pieces of at most MAX_PIECE_CHARS, at sentence
 * boundaries, keeping short sentences together. A single sentence longer
 * than that stays whole, up to MAX_INPUT_CHARS. A text with Nook's tags
 * (`tagged`, see blocks.ts) is never cut inside a tag, so each piece has
 * whole tags; text of the page's own that looks like tags is cut as usual.
 */
export function piecesOf(text: string, lang?: string, tagged = false): string[] {
  if (text.length <= MAX_PIECE_CHARS) return [text];
  const pieces = cut(text, lang, tagged);
  // A formatted element with too much text in it to cut around: the block is sent without its formatting.
  if (tagged && pieces.some((p) => p.length > MAX_INPUT_CHARS)) return cut(stripTags(text), lang, false);
  return pieces;
}

function cut(text: string, lang: string | undefined, tagged: boolean): string[] {
  const sentences = [...segmenter(lang).segment(text)].map((s) => s.segment);
  const pieces: string[] = [];
  let piece = "";
  /** Tags open at the end of the piece, so it is never cut inside one. */
  let depth = 0;
  for (const sentence of sentences) {
    if (piece && piece.length + sentence.length > MAX_PIECE_CHARS && (!tagged || depth === 0)) {
      pieces.push(piece);
      piece = "";
    }
    piece += sentence;
    depth += openTags(sentence);
    // A sentence too long for one request (rare: text with no full stops) is cut where it must be, unless that could be inside a tag.
    while (!tagged && piece.length > MAX_INPUT_CHARS) {
      pieces.push(piece.slice(0, MAX_INPUT_CHARS));
      piece = piece.slice(MAX_INPUT_CHARS);
    }
  }
  if (piece) pieces.push(piece);
  return pieces.map((p) => p.trim()).filter(Boolean);
}

/** Puts translated pieces of one block back together, in the target language's way. */
export const joinPieces = (pieces: readonly string[], to: string) => pieces.join(NO_SPACES.has(to) ? "" : " ");

/** A piece of a block to send: some of its lines, or part of a long one. */
export interface Passage {
  lines: string[];
  /** The first line it holds, by its place in the block. */
  line: number;
}

/**
 * A block's lines as pieces to send: neighbouring lines together, up to
 * MAX_PIECE_CHARS, so a sentence that runs over a line break is read whole,
 * and a longer line cut as piecesOf does. A full piece ends after the last
 * line that ends a sentence; running text with none goes on, up to
 * MAX_INPUT_CHARS, rather than be cut inside one. A blank line, or one with no
 * words, ends a piece. A line whose own text looks like Nook's tags goes
 * alone, as it would be mixed up with the tags of the others.
 */
export function passagesOf(lines: readonly Pick<Line, "source" | "format" | "apart">[], lang?: string): Passage[] {
  const passages: Passage[] = [];
  /** The last passage, while it can take more lines. */
  let open: Passage | undefined;
  /** How long its lines are as sent, with a line break between them. */
  let length = 0;
  for (const [line, { source, format, apart }] of lines.entries()) {
    const alone = !format && looksLikeTags(source);
    if (open && !apart && !alone && length + 1 + source.length <= MAX_PIECE_CHARS) {
      open.lines.push(source);
      length += 1 + source.length;
      continue;
    }
    if (open && !apart && !alone && source.length <= MAX_PIECE_CHARS) {
      const lines = [...open.lines, source];
      const end = lines.findLastIndex((next, i) => i > 0 && endsBetween(lines[i - 1], next));
      if (end > 0) {
        open.lines = lines.slice(0, end);
        open = { lines: lines.slice(end), line: open.line + end };
        passages.push(open);
        length = open.lines.join("\n").length;
        continue;
      }
      if (runsOn(lines) && length + 1 + source.length <= MAX_INPUT_CHARS) {
        open.lines = lines;
        length += 1 + source.length;
        continue;
      }
    }
    const pieces = piecesOf(source, lang, format !== undefined).map((text): Passage => ({ lines: [text], line }));
    passages.push(...pieces);
    open = pieces.length === 1 && !alone ? pieces[0] : undefined;
    length = source.length;
  }
  return passages;
}

/** Each line of a block, from its passages' translations; a line without one keeps its text. */
export function linesFrom(
  passages: readonly (Passage & { translations?: readonly (string | undefined)[] | undefined })[],
  count: number,
  to: string,
): string[] {
  const lines = Array.from({ length: count }, (): string[] => []);
  for (const { lines: sources, line, translations } of passages)
    for (const [i, source] of sources.entries()) lines[line + i]?.push(translations?.[i] ?? flatten(source));
  return lines.map((pieces) => joinPieces(pieces, to));
}

/** A selection's paragraphs (its lines), with the line breaks between them kept as parts of their own. */
export const paragraphs = (text: string) => text.split(/(\s*\n\s*)/);
