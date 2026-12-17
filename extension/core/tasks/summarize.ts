// summarize(): turns a selection or a page's article into a short summary,
// streamed back through the shared host connection (see host.ts). Text too
// long for one request is cut into parts; each part is turned into short
// notes, and the notes, in order, into the summary. Features call this and
// never see the model or the host.
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage, GenerateRequest, Priority } from "../runtime/protocol";
import { fitsContext, promptTokens } from "./budget";
import { generate, type Reply, type ReplyHandlers, TaskError } from "./host";
import { languageName } from "./language";
import { findRepetition } from "./repetition";
import { inWrongScript } from "./scripts";

/** What is summarized: a selection gets a few sentences, a page a gist and bullet points. */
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

const FORMAT: Record<SummaryKind, string> = {
  selection: "Write two to four sentences.",
  page: 'Start with one sentence that says what the page is about, then give up to five short bullet points with its main points, each on a line of its own starting with "• ".',
};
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
    ? `The user sends notes on a long ${noun}, made part by part, in order. Summarize the whole ${noun} in ${languageName(to)}.`
    : `Summarize the ${noun} the user sends in ${languageName(to)}.`;
  return [
    { role: "system", content: `${task} ${FORMAT[kind]} ${PLAIN}` },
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

/** Cuts a text that doesn't fit in two, at its middle, again until each piece fits. */
function halves(text: string, fits: (text: string) => boolean): string[] {
  if (fits(text) || text.length < 2) return [text];
  const middle = Math.floor(text.length / 2);
  return [...halves(text.slice(0, middle), fits), ...halves(text.slice(middle), fits)];
}

/**
 * Cuts `text` into parts that each pass `fits`, in order: whole paragraphs
 * together where they fit, a paragraph too long by itself at its sentence
 * ends, and a sentence too long by itself in halves.
 */
export function partsOf(text: string, fits: (part: string) => boolean): string[] {
  const units = text
    .split(/\n\s*\n|\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .flatMap((paragraph) =>
      fits(paragraph)
        ? [paragraph]
        : [...sentences.segment(paragraph)].flatMap(({ segment }) => halves(segment.trim(), fits)).filter(Boolean),
    );
  const parts: string[] = [];
  let current = "";
  for (const unit of units) {
    const joined = current ? `${current}\n\n${unit}` : unit;
    if (current && !fits(joined)) {
      parts.push(current);
      current = unit;
    } else current = joined;
  }
  if (current) parts.push(current);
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
    .replace(/^[ \t]*[-*•][ \t]+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Whether a reply can stand: not empty, and in a writing system the language and the source allow. */
const checksOut = (reply: string, source: string, to: string) => reply !== "" && !inWrongScript(reply, source, to);

export interface SummarizeOptions {
  kind: SummaryKind;
  /** The model family, from settings. */
  family: string;
  /** The language to write in. */
  to: string;
  title?: string;
  priority?: Priority;
  /** Called with the whole summary so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
  /** For a text in parts: called as part `index` (from 1) of `count` is read. */
  onPart?(index: number, count: number): void;
}

export interface Summary {
  text: string;
  /** Set when the summary was cut short: it began repeating itself, or reached the token limit. */
  cut?: "repetition" | "length";
  /** Set when the summary, asked for twice, was still empty or in the wrong writing system. */
  unsure?: boolean;
  /** Set when the text was longer than MAX_PARTS parts, and only its start was summarized. */
  partial?: boolean;
}

/** Sends one request and streams its reply; generate() unless a test passes its own. */
export type Sender = (request: GenerateRequest, handlers: ReplyHandlers) => PendingRequest<Reply>;

/** The temperature of the second try: at 0 the same prompt gives the same reply. */
const RETRY_TEMPERATURE = 0.5;
/** Why a reply was cut short, as Summary tells it. */
const CUTS = { stop: undefined, length: "length", stopped: "repetition" } as const;

const fits = (messages: ChatMessage[], maxTokens: number) => fitsContext(promptTokens(messages), maxTokens);

export function summarize(text: string, options: SummarizeOptions, send: Sender = generate): PendingRequest<Summary> {
  const { kind, family, to, title } = options;
  const priority = options.priority ?? "user";
  let current: PendingRequest<Reply> | undefined;
  let cancelled = false;

  /** One request, asked once more when the reply doesn't check out; `source` is the text it was made from. */
  const ask = async (
    messages: ChatMessage[],
    maxTokens: number,
    source: string,
    onText?: (text: string) => void,
  ): Promise<Summary> => {
    const once = async (temperature: number): Promise<Summary> => {
      if (cancelled) throw new TaskError("Cancelled", "cancelled", { family });
      onText?.("");
      const pending = send(
        { family, priority, messages, maxTokens, temperature },
        {
          onLoading: options.onLoading,
          onReply: (reply) => onText?.(cleanSummary(reply)),
          stopAt: (reply) => findRepetition(reply, source),
        },
      );
      current = pending;
      const { text: reply, finishReason } = await pending.result;
      return { text: cleanSummary(reply), cut: CUTS[finishReason] };
    };
    const first = await once(0);
    if (checksOut(first.text, source, to)) return first;
    console.warn("Nook: a summary didn't check out; asking once more", first.text);
    const second = await once(RETRY_TEMPERATURE);
    if (checksOut(second.text, source, to)) return second;
    return { ...(second.text ? second : first), unsure: true };
  };

  const result = (async (): Promise<Summary> => {
    const whole = summaryPrompt(text, { kind, to, title });
    if (fits(whole, SUMMARY_TOKENS)) return ask(whole, SUMMARY_TOKENS, text, options.onText);

    // Cut to fit the notes prompt of the last part, the longest one.
    const all = partsOf(text, (part) => fits(notesPrompt(part, MAX_PARTS, MAX_PARTS, to), NOTES_TOKENS));
    const parts = all.slice(0, MAX_PARTS);
    const notes: string[] = [];
    let unsure = false;
    for (const [i, part] of parts.entries()) {
      options.onPart?.(i + 1, parts.length);
      const note = await ask(notesPrompt(part, i + 1, parts.length, to), NOTES_TOKENS, part);
      unsure ||= note.unsure === true;
      notes.push(note.text);
    }
    // The notes fit one request in practice; should they not, the summary is made from those that fit.
    const fitsNotes = (joined: string) =>
      fits(summaryPrompt(joined, { kind, to, title, fromNotes: true }), SUMMARY_TOKENS);
    const kept = partsOf(notes.join("\n\n"), fitsNotes);
    const joined = kept[0] ?? "";
    const summary = await ask(
      summaryPrompt(joined, { kind, to, title, fromNotes: true }),
      SUMMARY_TOKENS,
      joined,
      options.onText,
    );
    return {
      ...summary,
      unsure: summary.unsure || unsure || undefined,
      partial: all.length > MAX_PARTS || kept.length > 1 || undefined,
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
