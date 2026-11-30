// How page text is cut into requests: a long block into pieces at sentence
// boundaries, and pieces into batches. Pure functions, so they run in Node.
import { BATCH_SIZE, MAX_INPUT_CHARS } from "../../core/tasks/translate";

/** A block longer than this is split at sentence boundaries into pieces up to this long. */
export const MAX_PIECE_CHARS = 400;
/** Most text one batch carries, so its reply stays a few seconds long. */
export const MAX_BATCH_CHARS = 1200;

/** Languages written without spaces between sentences. */
const NO_SPACES = new Set(["ja", "zh"]);

/**
 * Cuts a block's text into pieces of at most MAX_PIECE_CHARS, at sentence
 * boundaries, keeping short sentences together. A single sentence longer
 * than that stays whole, up to MAX_INPUT_CHARS.
 */
export function piecesOf(text: string, lang?: string): string[] {
  if (text.length <= MAX_PIECE_CHARS) return [text];
  const sentences = [...new Intl.Segmenter(lang, { granularity: "sentence" }).segment(text)].map((s) => s.segment);
  const pieces: string[] = [];
  let piece = "";
  for (const sentence of sentences) {
    if (piece && piece.length + sentence.length > MAX_PIECE_CHARS) {
      pieces.push(piece);
      piece = "";
    }
    piece += sentence;
    // A sentence too long for one request (rare: text with no full stops) is cut where it must be.
    while (piece.length > MAX_INPUT_CHARS) {
      pieces.push(piece.slice(0, MAX_INPUT_CHARS));
      piece = piece.slice(MAX_INPUT_CHARS);
    }
  }
  if (piece) pieces.push(piece);
  return pieces.map((p) => p.trim()).filter(Boolean);
}

/** Puts translated pieces of one block back together, in the target language's way. */
export const joinPieces = (pieces: readonly string[], to: string) => pieces.join(NO_SPACES.has(to) ? "" : " ");

/** Whether `next` can join a batch that holds `texts`: at most BATCH_SIZE texts and MAX_BATCH_CHARS together, but a first text always fits. */
export function fitsBatch(texts: readonly string[], next: string): boolean {
  if (texts.length === 0) return true;
  if (texts.length >= BATCH_SIZE) return false;
  return texts.reduce((sum, text) => sum + text.length, next.length) <= MAX_BATCH_CHARS;
}

/** A selection's paragraphs (its lines), with the line breaks between them kept as parts of their own. */
export const paragraphs = (text: string) => text.split(/(\s*\n\s*)/);
