// summarize(): turns a selection or a page's article into a short summary,
// streamed back through the shared host connection (see host.ts). Text too
// long for one request is cut into parts; each part is turned into short
// notes, and the notes, in order, into the summary. Features call this and
// never see the model or the host.
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage } from "../runtime/protocol";
import { estimateTokens, oneLine, promptTokens, roomLeft } from "./budget";
import { type CheckedOptions, type CheckedReply, checkedRequest, type Sender, usable } from "./checked";
import { generate } from "./host";
import { inLanguage, languageName } from "./language";

/** What is summarized: a selection or a whole page, which the prompt names. */
export type SummaryKind = "selection" | "page";

/** Longest summary: a gist and five bullet points take about 200 tokens in English, more in other scripts. */
const SUMMARY_TOKENS = 512;
/** Longest notes on one part: five short lines. */
export const NOTES_TOKENS = 384;
/**
 * Most parts read, about 400,000 characters of English: a safety cap, past
 * any article, so a giant page can't keep the GPU busy for many minutes.
 * Past it, the start is summarized, and the summary says so.
 */
export const MAX_PARTS = 30;

/** Most bullet points in a summary, and lines in the notes on a part; the prompts say "five". */
const MAX_POINTS = 5;

/** A bullet line as the model writes it: "-", "*" or "•" and a space. */
const BULLET_LINE = /^[ \t]*[-*•][ \t]+/gm;

/** Where each bullet line of a reply starts. */
export const pointStarts = (reply: string) => [...reply.matchAll(BULLET_LINE)].map((match) => match.index);

/** Where each new bullet line starts; tidy() drops one written again, so it doesn't count towards MAX_POINTS. */
function newPointStarts(reply: string): number[] {
  const starts = pointStarts(reply);
  const lines = starts.map((start) => reply.slice(start).split("\n", 1)[0]);
  return starts.filter((_, i) => lines.indexOf(lines[i]) === i);
}

/**
 * Where a summary's bullet point past MAX_POINTS starts, or -1. The prompt
 * asks for five at most, but a small model can run on, one point per part
 * of a long page, until the token limit cuts it off mid-sentence; the reply
 * ends there instead.
 */
export function pastLastPoint(reply: string): number {
  const points = newPointStarts(reply);
  // A gist written as a bullet point anyway is still the gist (cleanSummary takes its bullet off).
  const gist = points[0] === 0 ? 1 : 0;
  return points[MAX_POINTS + gist] ?? -1;
}

/** Where a note's line past MAX_POINTS starts, or -1; notes have no gist. */
const pastLastNote = (reply: string) => newPointStarts(reply)[MAX_POINTS] ?? -1;

/** One format for a page and a selection alike, so a summary reads the same wherever it came from. */
const FORMAT =
  'Start with one sentence that gives the gist, on a line of its own without a bullet. Then give short bullet points with the main points, at most five and only as many as the text has, each on a line of its own starting with "• ".';
const NOUN: Record<SummaryKind, string> = { selection: "text", page: "web page" };
/** Citations left after the page's reference lists are taken out (article.ts) are left out of the summary too. */
const PLAIN =
  "Use only what the text says, and leave out its citations, references and links to further reading. Reply in plain text without Markdown, and with no heading or introduction.";

export interface SummaryPromptOptions {
  kind: SummaryKind;
  /** The language to write in. */
  to: string;
  /** The page's title, which often says what it is about. */
  title?: string;
  /** Whether the text is notes on the parts of a longer text, rather than the text itself. */
  fromNotes?: boolean;
}

/**
 * Most of a page's title the prompt takes, on one line: a page can set any
 * title, and one too long would crowd out the text.
 */
const TITLE_CHARS = 300;

/**
 * The text with the request said again after it. A small model that has just
 * read a page in one language tends to go on in it. Asked only before the
 * text, Qwen3.5 4B, 2B and 0.8B all summarized some pages in the page's
 * language instead of the one asked for; asked again after it, 4B and 2B no
 * longer did, and 0.8B did far less.
 */
const withReminder = (text: string, reminder: string) => `${text}\n\n${reminder}`;

export function summaryPrompt(text: string, { kind, to, title, fromNotes }: SummaryPromptOptions): ChatMessage[] {
  const noun = NOUN[kind];
  const task = fromNotes
    ? `The user sends notes on a long ${noun}, made part by part, in order. Summarize the whole ${noun} in ${languageName(to)}, keeping only its most important points.`
    : `Summarize the ${noun} the user sends in ${languageName(to)}.`;
  return [
    { role: "system", content: `${task} ${FORMAT} ${PLAIN}` },
    {
      role: "user",
      content: withReminder(
        title ? `Title: ${oneLine(title, TITLE_CHARS)}\n\n${text}` : text,
        `Now write the summary in ${languageName(to)}: the gist first, then the bullet points.`,
      ),
    },
  ];
}

/** The prompt for notes on part `index` (from 1) of `count`. */
export function notesPrompt(part: string, index: number, count: number, to: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: `The user sends part ${index} of ${count} of a longer text. Write short notes in ${languageName(to)} on its main points: at most five lines, each starting with "- ". ${PLAIN}`,
    },
    { role: "user", content: withReminder(part, `Now write the notes in ${languageName(to)}.`) },
  ];
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** Cuts a text over `room` tokens in two, at its middle, again until each piece fits. */
function halves(text: string, room: number): string[] {
  if (estimateTokens(text) <= room || text.length < 2) return [text];
  const middle = Math.floor(text.length / 2);
  return [...halves(text.slice(0, middle), room), ...halves(text.slice(middle), room)];
}

/**
 * Cuts `text` into parts of at most `room` tokens (estimated), in order:
 * whole paragraphs together where they fit, a paragraph too long by itself
 * at its sentence ends, and a sentence too long by itself in halves. Stops
 * once it has one part past `limit`, so a caller can tell there is more.
 */
export function partsOf(text: string, room: number, limit = Number.POSITIVE_INFINITY): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const paragraph of text.split("\n")) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;
    const units =
      estimateTokens(trimmed) <= room
        ? [trimmed]
        : [...sentences.segment(trimmed)].flatMap(({ segment }) => halves(segment.trim(), room)).filter(Boolean);
    for (const unit of units) {
      // A unit's estimate plus one for the blank line before it; the sum runs, so each unit is counted once.
      const cost = estimateTokens(unit) + 1;
      if (current.length > 0 && tokens + cost > room) {
        parts.push(current.join("\n\n"));
        if (parts.length > limit) return parts;
        current = [];
        tokens = 0;
      }
      current.push(unit);
      tokens += cost;
    }
  }
  if (current.length > 0) parts.push(current.join("\n\n"));
  return parts;
}

/**
 * Tidies a reply for plain text. Small models write Markdown even when
 * asked not to: emphasis is dropped, headings lose their marks, and "-" or
 * "*" bullets become "•". A line written again is dropped.
 */
function tidy(reply: string): string {
  const lines = reply
    .replace(/\*\*|__/g, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(BULLET_LINE, "• ")
    .split("\n");
  return lines
    .filter((line, i) => line.trim() === "" || lines.indexOf(line) === i)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Tidies a summary as tidy() does. Its gist comes first, without a bullet, and loses one a small model gave it anyway. */
export const cleanSummary = (reply: string) => tidy(reply).replace(/^• /, "");

export interface SummarizeOptions {
  kind: SummaryKind;
  /** The model family, from settings. */
  family: string;
  /** The language to write in. */
  to: string;
  title?: string;
  /** Called with the whole summary so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1, or undefined while the request waits for a download. */
  onLoading?(fraction: number | undefined): void;
  /** For a text in parts: called as part `index` (from 1) of `count` is read. */
  onPart?(index: number, count: number): void;
  /** When the notes on the parts are too long for one request: called as group `index` (from 1) of `count` of them is combined. */
  onCombine?(index: number, count: number): void;
  /** Detects a reply's language, the browser's way unless a test passes its own. */
  detectIn?(text: string): Promise<string | undefined>;
}

/** `unsure` is set when the summary, or notes it was made from, still didn't check out when asked twice. */
export interface Summary extends CheckedReply {
  /** Set when only the text's start was summarized: it was longer than MAX_PARTS parts, or its notes couldn't be made short enough. */
  partial?: boolean;
}

export function summarize(text: string, options: SummarizeOptions, send: Sender = generate): PendingRequest<Summary> {
  const { kind, family, to, title } = options;
  let current: PendingRequest<CheckedReply> | undefined;
  let cancelled = false;

  /** One request, made from `source`, asked once more when its reply is empty, in the wrong language or loops. */
  const ask = (
    messages: ChatMessage[],
    source: string,
    reply: Pick<CheckedOptions, "clean" | "endAt" | "onText"> & { maxTokens: number },
  ) => {
    const { maxTokens, ...handlers } = reply;
    const pending = checkedRequest(
      { family, priority: "user", messages, maxTokens },
      source,
      {
        ...handlers,
        // Greedy replies loop now and then; the warmer second try usually doesn't.
        retryLoops: true,
        checksOut: async (text) => usable(text, source, to) && (await inLanguage(text, to, options.detectIn)),
        onLoading: options.onLoading,
      },
      send,
    );
    current = pending;
    // A cancel between two requests stops the next one too.
    if (cancelled) pending.cancel();
    return pending.result;
  };
  const summaryOf = (joined: string, fromNotes: boolean) =>
    ask(summaryPrompt(joined, { kind, to, title, fromNotes }), joined, {
      maxTokens: SUMMARY_TOKENS,
      clean: cleanSummary,
      endAt: pastLastPoint,
      onText: options.onText,
    });
  /** Room left in prompt `prompt` beside a reply of `maxTokens`: for the text, when the prompt is made around an empty one. */
  const room = (prompt: ChatMessage[], maxTokens: number) => roomLeft(promptTokens(prompt), maxTokens);

  const result = (async (): Promise<Summary> => {
    if (room(summaryPrompt(text, { kind, to, title }), SUMMARY_TOKENS) >= 0) return summaryOf(text, false);

    // Cut to fit the notes prompt of the last part, the longest one.
    const partRoom = room(notesPrompt("", MAX_PARTS, MAX_PARTS, to), NOTES_TOKENS);
    const parts = partsOf(text, partRoom, MAX_PARTS);
    let unsure = false;
    /** Notes on each of `texts`, in order, with `onEach` called as each is begun. */
    const notesOn = async (texts: string[], onEach?: (index: number, count: number) => void) => {
      const notes: string[] = [];
      for (const [i, part] of texts.entries()) {
        onEach?.(i + 1, texts.length);
        const note = await ask(notesPrompt(part, i + 1, texts.length, to), part, {
          maxTokens: NOTES_TOKENS,
          clean: tidy,
          endAt: pastLastNote,
        });
        unsure ||= note.unsure === true;
        notes.push(note.text);
      }
      return notes.join("\n\n");
    };
    let notes = await notesOn(parts.slice(0, MAX_PARTS), options.onPart);
    // Notes on many parts can be too long for one request: then notes on groups of them, again until they fit.
    // Each group holds many notes, so every round cuts their length several times over; a round
    // that doesn't (too little room for even the notes on one group) stops, so the work always ends.
    const notesRoom = room(summaryPrompt("", { kind, to, title, fromNotes: true }), SUMMARY_TOKENS);
    while (estimateTokens(notes) > notesRoom) {
      const shorter = await notesOn(partsOf(notes, partRoom), options.onCombine);
      if (estimateTokens(shorter) >= estimateTokens(notes)) break;
      notes = shorter;
    }
    // Notes that stopped shrinking still too long: the summary is of the notes that fit, and says so.
    const fit = estimateTokens(notes) <= notesRoom;
    if (!fit) notes = partsOf(notes, notesRoom)[0] ?? "";
    const summary = await summaryOf(notes, true);
    return {
      ...summary,
      unsure: summary.unsure || unsure || undefined,
      partial: parts.length > MAX_PARTS || !fit || undefined,
    };
  })();
  return {
    result,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}
