// A guard against replies stuck in a loop, which small models fall into
// (Nook Bench E3: one word repeated until the token limit). It looks at the
// end of the text for one piece repeated back to back.

/** A loop must repeat at least this often... */
const MIN_REPEATS = 4;
/** ...and cover at least this many characters, so "ha ha ha" or "..." pass. */
const MIN_CHARS = 40;
/** Longest repeated piece looked for: about one sentence. */
const MAX_UNIT = 120;

/** The shortest piece that `piece` is copies of: "." for "....", "ab" for "abab". */
function root(piece: string): string {
  for (let size = 1; size < piece.length; size++) {
    if (piece.length % size === 0 && piece.slice(0, size).repeat(piece.length / size) === piece)
      return piece.slice(0, size);
  }
  return piece;
}

/**
 * Whether the source has a run of the same piece as `run`, long enough to
 * be a loop and at least half as long: a model may well write a few more
 * dots than the source had, but not thousands.
 */
function inSource(run: string, piece: string, source: string): boolean {
  const unit = root(piece);
  const length = Math.max(MIN_CHARS, Math.ceil(run.length / 2));
  return source.includes(unit.repeat(Math.max(MIN_REPEATS, Math.ceil(length / unit.length))));
}

/**
 * Where a repeating tail starts, keeping one copy of the repeated piece, or
 * -1 if the text doesn't end in a loop. A run the source text has too (dot
 * leaders, separator lines) is translated faithfully, not a loop.
 */
export function findRepetition(text: string, source = ""): number {
  for (let unit = 1; unit <= Math.min(MAX_UNIT, Math.floor(text.length / MIN_REPEATS)); unit++) {
    const piece = text.slice(text.length - unit);
    let repeats = 1;
    // startsWith treats a negative position as 0, so stop at the start of the text.
    while (unit * (repeats + 1) <= text.length && text.startsWith(piece, text.length - unit * (repeats + 1))) repeats++;
    if (repeats < MIN_REPEATS || repeats * unit < MIN_CHARS) continue;
    if (inSource(text.slice(text.length - repeats * unit), piece, source)) continue;
    return text.length - (repeats - 1) * unit;
  }
  return -1;
}
