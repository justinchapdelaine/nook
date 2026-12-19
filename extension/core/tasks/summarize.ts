// summarize(): turns a selection or a page's article into a short summary,
// streamed back through the shared host connection (see host.ts). Text too
// long for one request is cut into parts; each part is turned into short
// notes, and the notes, in order, into the summary. Features call this and
// never see the model or the host.
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage } from "../runtime/protocol";
import { estimateTokens, promptTokens, roomLeft } from "./budget";
import { type CheckedReply, checkedRequest, type Sender, usable } from "./checked";
import { generate } from "./host";
import { inLanguage, languageName } from "./language";

/** What is summarized: a selection or a whole page, which the prompt names. */
export type SummaryKind = "selection" | "page";

/** Longest summary: a gist and five bullet points take about 200 tokens in English, more in other scripts. */
export const SUMMARY_TOKENS = 512;
/** Longest notes on one part: five short lines. */
export const NOTES_TOKENS = 384;
/**
 * Most parts read, about 110,000 characters of English, so a very long page
 * still answers in well under a minute; past it, the start is summarized.
 * The notes on that many parts fit one request (summarize.test.ts checks it).
 */
export const MAX_PARTS = 8;

/** Most bullet points in a summary, and lines in the notes on a part; the prompts say "five". */
const MAX_POINTS = 5;

/** A bullet line as the model writes it: "-", "*" or "•" and a space. */
const BULLET_LINE = /^[ \t]*[-*•][ \t]+/gm;

/**
 * Where a reply's bullet point past MAX_POINTS starts, or -1. The prompt
 * asks for five at most, but a small model can run on, one point per part
 * of a long page, until the token limit cuts it off mid-sentence; the reply
 * ends there instead.
 */
export function pastLastPoint(reply: string): number {
  return [...reply.matchAll(BULLET_LINE)][MAX_POINTS]?.index ?? -1;
}

/** One format for a page and a selection alike, so a summary reads the same wherever it came from. */
const FORMAT =
  'Start with one sentence that gives the gist. Then give short bullet points with the main points, at most five and only as many as the text has, each on a line of its own starting with "• ".';
const NOUN: Record<SummaryKind, string> = { selection: "text", page: "web page" };
const PLAIN = "Use only what the text says. Reply in plain text without Markdown, and with no heading or introduction.";

export interface SummaryPromptOptions {
  kind: SummaryKind;
  /** The language to write in. */
  to: string;
  /** The page's title, which often says what it is about. */
  title?: string;
  /** Whether the text is notes on the parts of a longer text, rather than the text itself. */
  fromNotes?: boolean;
}

export function summaryPrompt(text: string, { kind, to, title, fromNotes }: SummaryPromptOptions): ChatMessage[] {
  const noun = NOUN[kind];
  const task = fromNotes
    ? `The user sends notes on a long ${noun}, made part by part, in order. Summarize the whole ${noun} in ${languageName(to)}, keeping only its most important points.`
    : `Summarize the ${noun} the user sends in ${languageName(to)}.`;
  return [
    { role: "system", content: `${task} ${FORMAT} ${PLAIN}` },
    { role: "user", content: title ? `Title: ${title}\n\n${text}` : text },
  ];
}

/** The prompt for notes on part `index` (from 1) of `count`. */
export function notesPrompt(part: string, index: number, count: number, to: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: `The user sends part ${index} of ${count} of a longer text. Write short notes in ${languageName(to)} on its main points: at most five lines, each starting with "- ". ${PLAIN}`,
    },
    { role: "user", content: part },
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
 * Tidies a reply for plain text. Small models write Markdown even when asked
 * not to: emphasis is dropped, headings lose their marks, and "-" or "*"
 * bullets become "•".
 */
export function cleanSummary(reply: string): string {
  return reply
    .replace(/\*\*|__/g, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(BULLET_LINE, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface SummarizeOptions {
  kind: SummaryKind;
  /** The model family, from settings. */
  family: string;
  /** The language to write in. */
  to: string;
  title?: string;
  /** Called with the whole summary so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
  /** For a text in parts: called as part `index` (from 1) of `count` is read. */
  onPart?(index: number, count: number): void;
  /** Detects a reply's language, the browser's way unless a test passes its own. */
  detectIn?(text: string): Promise<string | undefined>;
}

/** `unsure` is set when the summary, or notes it was made from, still came back empty or in the wrong writing system when asked twice. */
export interface Summary extends CheckedReply {
  /** Set when the text was longer than MAX_PARTS parts, and only its start was summarized. */
  partial?: boolean;
}

export function summarize(text: string, options: SummarizeOptions, send: Sender = generate): PendingRequest<Summary> {
  const { kind, family, to, title } = options;
  let current: PendingRequest<CheckedReply> | undefined;
  let cancelled = false;

  /** One request, made from `source`, asked once more when its reply is empty or in the wrong script. */
  const ask = (messages: ChatMessage[], maxTokens: number, source: string, onText?: (text: string) => void) => {
    const pending = checkedRequest(
      { family, priority: "user", messages, maxTokens },
      source,
      {
        clean: cleanSummary,
        checksOut: async (reply) => usable(reply, source, to) && (await inLanguage(reply, to, options.detectIn)),
        endAt: pastLastPoint,
        onText,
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
    ask(summaryPrompt(joined, { kind, to, title, fromNotes }), SUMMARY_TOKENS, joined, options.onText);
  /** Room for the text in a prompt made by `prompt`, around an empty text, beside a reply of `maxTokens`. */
  const room = (prompt: ChatMessage[], maxTokens: number) => roomLeft(promptTokens(prompt), maxTokens);

  const result = (async (): Promise<Summary> => {
    const whole = summaryPrompt(text, { kind, to, title });
    if (roomLeft(promptTokens(whole), SUMMARY_TOKENS) >= 0) return summaryOf(text, false);

    // Cut to fit the notes prompt of the last part, the longest one.
    const parts = partsOf(text, room(notesPrompt("", MAX_PARTS, MAX_PARTS, to), NOTES_TOKENS), MAX_PARTS);
    const read = parts.slice(0, MAX_PARTS);
    const notes: string[] = [];
    let unsure = false;
    for (const [i, part] of read.entries()) {
      options.onPart?.(i + 1, read.length);
      const note = await ask(notesPrompt(part, i + 1, read.length, to), NOTES_TOKENS, part);
      unsure ||= note.unsure === true;
      notes.push(note.text);
    }
    // The notes fit one request unless they ran far longer than English usually does; then the summary is made from those that fit.
    const notesRoom = room(summaryPrompt("", { kind, to, title, fromNotes: true }), SUMMARY_TOKENS);
    const [kept = "", more] = partsOf(notes.join("\n\n"), notesRoom, 1);
    const summary = await summaryOf(kept, true);
    return {
      ...summary,
      unsure: summary.unsure || unsure || undefined,
      partial: parts.length > MAX_PARTS || more !== undefined || undefined,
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
