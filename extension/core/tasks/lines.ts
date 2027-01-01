// Text of several lines, sent together so a sentence that runs over a line
// break is read whole. The model answers a list or a poem line for line, but
// a sentence broken across lines comes back on one line (docs/bench-results.md),
// so the number of lines in its reply says which it was, for any language
// and any site. Pure functions, so they run in Node.
import { flatten } from "./budget";
import { allTags, parseTags, stripTags, TAG } from "./tags";
import { CJK, SPACELESS } from "./text";

/** A reply's lines, without blank ones. */
export const replyLines = (text: string) => text.split("\n").map(flatten).filter(Boolean);

const ENDS_CJK = new RegExp(`(?:${CJK.source})$`, "u");
const STARTS_CJK = new RegExp(`^(?:${CJK.source})`, "u");

/** Lines as one text: with a space between them, but not between two in Chinese or Japanese. */
export const joinLines = (lines: readonly string[]) =>
  lines.reduce((text, line) =>
    ENDS_CJK.test(stripTags(text)) && STARTS_CJK.test(stripTags(line)) ? text + line : `${text} ${line}`,
  );

/** Made on first use: most pages never lay a sentence out over several lines. */
let segmenter: Intl.Segmenter | undefined;
const wordsIn = (text: string) => {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
  return segmenter.segment(text);
};

/** Where a text can go on to a new line: the start of each word outside its tags, with how much text comes before it. */
function wordStarts(text: string): { at: number; length: number }[] {
  const starts: { at: number; length: number }[] = [];
  let depth = 0;
  let cursor = 0;
  let length = 0;
  /** The last character before the cursor, outside any tag. */
  let previous = "";
  const read = (end: number) => {
    const stretch = text.slice(cursor, end);
    for (const { segment, index, isWordLike } of wordsIn(stretch)) {
      const at = cursor + index;
      const starting = /\s/.test(previous) ? /\S/.test(segment) : isWordLike && SPACELESS.test(previous);
      if (depth === 0 && starting) starts.push({ at, length: length + index });
      previous = segment.at(-1) ?? previous;
    }
    length += stretch.length;
  };
  for (const match of text.matchAll(TAG)) {
    read(match.index);
    if (!match[1] && depth === 0 && /\s/.test(previous)) starts.push({ at: match.index, length });
    depth += match[1] ? -1 : 1;
    cursor = match.index + match[0].length;
  }
  read(text.length);
  return starts;
}

/**
 * Lays a sentence's translation out over the lines its source took, each
 * getting its share of the words. A tag stays on its own line, since the
 * page's elements never move.
 */
export function spread(translation: string, sources: readonly string[]): string[] {
  if (sources.length === 1) return [translation.trim()];
  const starts = wordStarts(translation);
  const total = stripTags(translation).length;
  const lengths = sources.map((source) => stripTags(source).length);
  const all = lengths.reduce((sum, length) => sum + length, 0);
  /** Which line each tag belongs to. */
  const lineOf = new Map(
    sources.flatMap((source, line) => {
      const tree = parseTags(source);
      return "problem" in tree ? [] : allTags(tree).map(({ id }) => [id, line] as const);
    }),
  );
  const tags = [...translation.matchAll(TAG)].map((m) => ({
    at: m.index,
    end: m.index + m[0].length,
    line: lineOf.get(Number(m[3])) ?? 0,
  }));
  const lines: string[] = [];
  let from = 0;
  let before = 0;
  for (const [line, length] of lengths.slice(0, -1).entries()) {
    before += length;
    const share = (before / all) * total;
    const min = tags.findLast((t) => t.line <= line)?.end ?? 0;
    const max = tags.find((t) => t.line > line)?.at ?? translation.length;
    const [nearest] = starts
      .filter(({ at }) => at > from && at >= min && at <= max)
      .sort((a, b) => Math.abs(a.length - share) - Math.abs(b.length - share));
    const to = Math.max(from, nearest?.at ?? max);
    lines.push(translation.slice(from, to).trim());
    from = to;
  }
  lines.push(translation.slice(from).trim());
  return lines;
}

const wordsOf = (line: string | undefined) => stripTags(line ?? "").trim();

/** Whether a line starts with a bullet, or a symbol used as one ("✧"). Other signs, such as "$" or "#", can open any line of a sentence. */
const startsItem = (line: string | undefined) => /^(?:[-–*•·・‣◦※→∟└├]|\p{So})/u.test(wordsOf(line));

/** Whether a sentence or an item ends between a line and the next. */
export const endsBetween = (line: string | undefined, next: string | undefined) =>
  /[.!?:。！？：…]$/u.test(wordsOf(line)) || startsItem(next);

/** Whether a line starts with a number as in a numbered list ("2.", "2)", "②"), not one such as "2.5". */
const startsNumbered = (line: string) => /^(?:[0-9０-９]{1,2}[.)．）、](?![0-9０-９])|[①-⑳])/.test(wordsOf(line));

/**
 * Whether lines are items of a list, by their bullets or numbers. One
 * number isn't enough: a sentence can go on with one ("bis zum / 3. Mai").
 */
export const areItems = (lines: readonly string[]) =>
  lines.slice(1).some(startsItem) || lines.filter(startsNumbered).length > 1;

/**
 * Whether lines are running text wrapped at some width: a sentence ends
 * inside one of them, none is an item of a list, and all but the last are
 * about as long, where separate short lines would differ.
 */
export function runsOn(lines: readonly string[]): boolean {
  const lengths = lines.map((line) => wordsOf(line).length);
  const longest = Math.max(...lengths);
  return (
    !areItems(lines) &&
    lengths.slice(0, -1).every((length) => length >= longest / 2) &&
    lines.some((line) =>
      /(?:\p{L}|\d{3})["'”’»)]*\s?[.!?…]\s+["'“‘«(]*\p{L}|[。！？]\s*[\p{L}\p{N}]/u.test(wordsOf(line)),
    )
  );
}

/**
 * Where to cut lines the model didn't answer line for line, to ask for each
 * half on its own: near the middle, and rather where a sentence or an item
 * ends than inside a sentence that runs on.
 */
export function middle(lines: readonly string[]): number {
  const cost = (at: number) =>
    Math.abs(at - lines.length / 2) + (endsBetween(lines[at - 1], lines[at]) ? 0 : lines.length / 4);
  let best = 1;
  for (let at = 2; at < lines.length; at++) if (cost(at) < cost(best)) best = at;
  return best;
}
