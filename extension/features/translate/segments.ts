// How text is cut up for translation: a long block into pieces at sentence
// boundaries, and a selection into paragraphs. Pure functions, so they run
// in Node.
import { openTags, stripTags } from "../../core/tasks/tags";
import { MAX_INPUT_CHARS } from "../../core/tasks/translate";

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

/** A selection's paragraphs (its lines), with the line breaks between them kept as parts of their own. */
export const paragraphs = (text: string) => text.split(/(\s*\n\s*)/);
