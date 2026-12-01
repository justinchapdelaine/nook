// translate(): turns a piece of text into a translation request, streams the
// answer back, and checks it. Features call this and never see the model or
// the host: this module owns the connection and turns host errors into reasons.
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage, GenerateRequest, Priority } from "../runtime/protocol";
import { hostClient, TaskError, toTaskError } from "./host";
import { findRepetition } from "./repetition";
import { inWrongScript } from "./scripts";

/** Longest text one request takes: with its answer, it fits the 8K context window even for Chinese or Japanese. */
export const MAX_INPUT_CHARS = 4000;
/** Never ask for more than this many tokens. */
const MAX_OUTPUT_TOKENS = 3072;

/**
 * A token limit sized to the input, so a reply stuck repeating itself stops
 * soon. A token is at least one character in every language Nook offers,
 * and a translation rarely runs past 1.5 times the source's length.
 */
export function maxTokensFor(text: string): number {
  return Math.min(MAX_OUTPUT_TOKENS, Math.ceil(text.length * 1.5) + 64);
}

const englishNames = new Intl.DisplayNames(["en"], { type: "language" });
const languageName = (code: string) => englishNames.of(code) ?? code;

export function translatePrompt(text: string, from: string | undefined, to: string): ChatMessage[] {
  const source = from ? ` from ${languageName(from)}` : "";
  return [
    {
      role: "system",
      content: `Translate the user's text${source} to ${languageName(to)}. Reply in plain text with the translation only, without Markdown, notes, quotes or explanations.`,
    },
    { role: "user", content: text },
  ];
}

export interface TranslateOptions {
  family: string;
  priority: Priority;
  /** Source language, when known. */
  from?: string;
  to: string;
  /** Called with the whole translation so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
}

export interface Translation {
  text: string;
  /** Set when the reply was cut short: it began repeating itself, or reached the token limit. */
  cut?: "repetition" | "length";
}

/**
 * Tidies a reply for `source`. Small models wrap titles in Markdown emphasis
 * even when asked not to, and Nook shows plain text, so asterisks the source
 * didn't have are dropped.
 */
const cleanerFor = (source: string) =>
  source.includes("*") ? (reply: string) => reply.trim() : (reply: string) => reply.replaceAll("*", "").trim();

/**
 * Runs one translation request with the repetition guard watching its
 * stream: when the reply starts looping, the request is cancelled and the
 * reply kept up to the loop. `onReply` gets the reply so far each time it
 * changes. Host failures reject with TaskError.
 */
function guardedRequest(
  request: Omit<GenerateRequest, "temperature">,
  source: string,
  options: { onReply?(reply: string): void; onLoading?(fraction: number): void },
): PendingRequest<{ reply: string; cut?: Translation["cut"] }> {
  let reply = "";
  let repeatedAt = -1;
  const pending = hostClient().request(
    { type: "generate", request: { ...request, temperature: 0 } },
    {
      onProgress: (_text, fraction) => options.onLoading?.(fraction),
      onRestart: () => {
        reply = "";
        options.onReply?.("");
      },
      onDelta: (delta) => {
        if (repeatedAt >= 0) return;
        reply += delta;
        repeatedAt = findRepetition(reply, source);
        if (repeatedAt >= 0) {
          reply = reply.slice(0, repeatedAt);
          pending.cancel();
        }
        options.onReply?.(reply);
      },
    },
  );
  const result = (async () => {
    try {
      const { finishReason } = await pending.result;
      return finishReason === "length" ? { reply, cut: "length" as const } : { reply };
    } catch (error) {
      // The guard cancelled the reply itself; what came before the loop is the answer.
      if (repeatedAt >= 0) return { reply, cut: "repetition" as const };
      throw toTaskError(error);
    }
  })();
  return { result, cancel: pending.cancel };
}

export function translate(text: string, options: TranslateOptions): PendingRequest<Translation> {
  const clean = cleanerFor(text);
  const request = guardedRequest(
    {
      family: options.family,
      priority: options.priority,
      messages: translatePrompt(text, options.from, options.to),
      maxTokens: maxTokensFor(text),
    },
    text,
    { onLoading: options.onLoading, onReply: (reply) => options.onText?.(clean(reply)) },
  );
  const result = request.result.then(({ reply, cut }) => (cut ? { text: clean(reply), cut } : { text: clean(reply) }));
  return { result, cancel: request.cancel };
}

/** Most texts one batch request takes (Nook Bench E6: 4 is about 15% faster per text than 1, with no loss). */
export const BATCH_SIZE = 4;
/** Most text one batch carries, so its reply stays a few seconds long and well inside the token limit. */
export const MAX_BATCH_CHARS = 1200;

/** Whether `next` can join a batch that holds `texts`: at most BATCH_SIZE texts and MAX_BATCH_CHARS together, but a first text always fits. */
export function fitsBatch(texts: readonly string[], next: string): boolean {
  if (texts.length === 0) return true;
  if (texts.length >= BATCH_SIZE) return false;
  return texts.reduce((sum, text) => sum + text.length, next.length) <= MAX_BATCH_CHARS;
}

export function batchPrompt(texts: readonly string[], from: string | undefined, to: string): ChatMessage[] {
  const source = from ? ` from ${languageName(from)}` : "";
  return [
    {
      role: "system",
      content:
        `Translate${source} to ${languageName(to)}. The user sends a JSON array of ${texts.length} separate texts from one web page. ` +
        `Reply with JSON only, in this shape: {"translations":["..."]}, with exactly ${texts.length} strings: the translation of each text, in the same order. ` +
        `Translate each text on its own, in plain text without Markdown, notes or explanations, and write every translation in ${languageName(to)}.`,
    },
    { role: "user", content: JSON.stringify(texts) },
  ];
}

/** The reply's JSON schema: exactly `count` strings, so a reply can't drop, merge or add texts. */
export function batchSchema(count: number): string {
  return JSON.stringify({
    type: "object",
    properties: {
      translations: { type: "array", minItems: count, maxItems: count, items: { type: "string" } },
    },
    required: ["translations"],
    additionalProperties: false,
  });
}

/**
 * Whether a batch's translations look misplaced. The schema fixes how many
 * there are, not which text each belongs to, and a small model sometimes
 * spreads one long text over the next texts' places, or hands a text back
 * untranslated. A translation far longer or shorter than its text,
 * compared with the batch as a whole (languages differ in length, so the
 * batch's own ratio is the yardstick), or a sentence handed back as it
 * was, sends the batch back to be translated text by text.
 */
/**
 * Whether a text reads as running prose, which a translation always changes:
 * four words or more, mostly lower case. A list of names or a title, often
 * the same in every language, isn't.
 */
function prose(text: string): boolean {
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return words.length >= 4 && words.filter((w) => /^\P{L}*\p{Ll}/u.test(w)).length > words.length / 2;
}

export function misaligned(translations: readonly string[], texts: readonly string[]): boolean {
  // The padding keeps short texts, such as a menu item, from swinging the ratio.
  const PAD = 12;
  const length = (list: readonly string[]) => list.reduce((sum, t) => sum + t.length + PAD, 0);
  const overall = length(translations) / length(texts);
  return translations.some((translation, i) => {
    const text = texts[i] ?? "";
    const ratio = (translation.length + PAD) / (text.length + PAD) / overall;
    if (ratio < 1 / 2.5 || ratio > 2.5) return true;
    const same = (t: string) => t.replace(/\s+/g, " ").trim();
    return prose(text) && same(translation) === same(text);
  });
}

/**
 * A batch reply's translations, or undefined when it doesn't check out:
 * wrong count, a translation left empty, one written in another language's
 * script (see inWrongScript), or translations that look misplaced (see
 * misaligned).
 */
export function parseBatch(reply: string, texts: readonly string[], to: string): string[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply);
  } catch {
    return undefined;
  }
  const translations = (parsed as { translations?: unknown } | null)?.translations;
  if (!Array.isArray(translations) || translations.length !== texts.length) return undefined;
  const result = translations.map((t, i) => (typeof t === "string" ? cleanerFor(texts[i] ?? "")(t) : ""));
  if (!result.every((t, i) => t !== "" && !inWrongScript(t, texts[i] ?? "", to))) return undefined;
  return misaligned(result, texts) ? undefined : result;
}

export interface BatchOptions {
  family: string;
  priority: Priority;
  /** Source language, when known; one for the whole batch. */
  from?: string;
  to: string;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
}

/**
 * Translates separate texts, as many as fitsBatch allows, in one request,
 * the reply held to a JSON array of the same length. A reply that doesn't
 * check out (cut off, stuck repeating itself, or a translation left empty)
 * is not retried as a batch: each text is then translated on its own, so
 * one bad reply costs a few small requests rather than the batch. A single
 * text goes straight to translate(). The result has one translation per
 * text, in order; a text whose own translation came back empty, cut short
 * or in the wrong script is undefined. A host failure rejects with TaskError.
 */
export function translateBatch(
  texts: readonly string[],
  options: BatchOptions,
): PendingRequest<(string | undefined)[]> {
  if (!texts.every((text, i) => fitsBatch(texts.slice(0, i), text))) throw new Error("Too much text for one batch");
  let cancelled = false;
  let current: PendingRequest<unknown> | undefined;
  const cancel = () => {
    cancelled = true;
    current?.cancel();
  };
  const source = texts.join("\n");
  const result = (async () => {
    if (texts.length > 1) {
      const request = guardedRequest(
        {
          family: options.family,
          priority: options.priority,
          messages: batchPrompt(texts, options.from, options.to),
          // Quotes, commas and the JSON around the texts take a few tokens each.
          maxTokens: Math.min(MAX_OUTPUT_TOKENS, maxTokensFor(source) + 16 * texts.length),
          jsonSchema: batchSchema(texts.length),
        },
        source,
        { onLoading: options.onLoading },
      );
      current = request;
      const { reply, cut } = await request.result;
      const parsed = cut ? undefined : parseBatch(reply, texts, options.to);
      if (parsed) return parsed;
      console.warn(`Nook: a batch of ${texts.length} didn't check out; translating each text on its own`, reply);
    }
    const each: (string | undefined)[] = [];
    for (const text of texts) {
      if (cancelled) throw new TaskError("Cancelled", "cancelled");
      const single = translate(text, options);
      current = single;
      // A reply cut short would lose the rest of the text, and one in the wrong script isn't a translation: both count as failed.
      const { text: translation, cut } = await single.result;
      each.push(cut || !translation || inWrongScript(translation, text, options.to) ? undefined : translation);
    }
    return each;
  })();
  return { result, cancel };
}
