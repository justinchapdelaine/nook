// translate(): turns a piece of text into a translation request, streams the
// answer back, and checks it. Features call this and never see the model or
// the host: this module owns the connection and turns host errors into reasons.
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage, Priority } from "../runtime/protocol";
import { hostClient, TaskError, toTaskError } from "./host";
import { findRepetition } from "./repetition";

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
      content: `Translate the user's text${source} to ${languageName(to)}. Keep the same paragraphs and line breaks. Reply in plain text with the translation only, without Markdown, notes, quotes or explanations.`,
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

export function translate(text: string, options: TranslateOptions): PendingRequest<Translation> {
  const clean = cleanerFor(text);
  let sofar = "";
  let repeatedAt = -1;
  const request = hostClient().request(
    {
      type: "generate",
      request: {
        family: options.family,
        priority: options.priority,
        messages: translatePrompt(text, options.from, options.to),
        maxTokens: maxTokensFor(text),
        temperature: 0,
      },
    },
    {
      onProgress: (_text, fraction) => options.onLoading?.(fraction),
      onRestart: () => {
        sofar = "";
        options.onText?.("");
      },
      onDelta: (delta) => {
        if (repeatedAt >= 0) return;
        sofar += delta;
        repeatedAt = findRepetition(sofar, text);
        if (repeatedAt >= 0) {
          sofar = sofar.slice(0, repeatedAt);
          request.cancel();
        }
        options.onText?.(clean(sofar));
      },
    },
  );
  const result = (async (): Promise<Translation> => {
    try {
      const { finishReason } = await request.result;
      return finishReason === "length" ? { text: clean(sofar), cut: "length" } : { text: clean(sofar) };
    } catch (error) {
      // The guard cancelled the reply itself; what came before the loop is the answer.
      if (repeatedAt >= 0) return { text: clean(sofar), cut: "repetition" };
      throw toTaskError(error);
    }
  })();
  return { result, cancel: request.cancel };
}

/** Most texts one batch request takes (Nook Bench E6: 4 is about 15% faster per text than 1, with no loss). */
export const BATCH_SIZE = 4;

export function batchPrompt(texts: readonly string[], from: string | undefined, to: string): ChatMessage[] {
  const source = from ? ` from ${languageName(from)}` : "";
  return [
    {
      role: "system",
      content:
        `Translate${source} to ${languageName(to)}. The user sends a JSON array of ${texts.length} separate texts from one web page. ` +
        `Reply with JSON only, in this shape: {"translations":["..."]}, with exactly ${texts.length} strings: the translation of each text, in the same order. ` +
        "Translate each text on its own, in plain text without Markdown, notes or explanations.",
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

/** A batch reply's translations, or undefined when it doesn't check out: wrong count, or an empty translation of a text. */
export function parseBatch(reply: string, texts: readonly string[]): string[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply);
  } catch {
    return undefined;
  }
  const translations = (parsed as { translations?: unknown } | null)?.translations;
  if (!Array.isArray(translations) || translations.length !== texts.length) return undefined;
  const result = translations.map((t, i) => (typeof t === "string" ? cleanerFor(texts[i] as string)(t) : ""));
  return result.every((t, i) => t !== "" || (texts[i] as string).trim() === "") ? result : undefined;
}

export interface BatchOptions {
  family: string;
  priority: Priority;
  /** Source language, when known; one for the whole batch. */
  from?: string;
  to: string;
}

/**
 * Translates up to BATCH_SIZE separate texts in one request, the reply held
 * to a JSON array of the same length. A reply that doesn't check out (cut
 * off, stuck repeating itself, or a translation left empty) is not retried
 * as a batch: each text is then translated on its own, so one bad reply
 * costs a few small requests rather than the batch. The result has one
 * translation per text, in order; a text whose own translation came back
 * empty is undefined. A host failure rejects with TaskError.
 */
export function translateBatch(
  texts: readonly string[],
  options: BatchOptions,
): PendingRequest<(string | undefined)[]> {
  let cancelled = false;
  let current: PendingRequest<unknown> | undefined;
  const cancel = () => {
    cancelled = true;
    current?.cancel();
  };
  const source = texts.join("\n");
  const result = (async () => {
    let reply = "";
    let looped = false;
    const request = hostClient().request(
      {
        type: "generate",
        request: {
          family: options.family,
          priority: options.priority,
          messages: batchPrompt(texts, options.from, options.to),
          // Quotes, commas and the JSON around the texts take a few tokens each.
          maxTokens: Math.min(MAX_OUTPUT_TOKENS, maxTokensFor(source) + 16 * texts.length),
          temperature: 0,
          jsonSchema: batchSchema(texts.length),
        },
      },
      {
        onRestart: () => {
          reply = "";
        },
        onDelta: (delta) => {
          if (looped) return;
          reply += delta;
          if (findRepetition(reply, source) >= 0) {
            looped = true;
            request.cancel();
          }
        },
      },
    );
    current = request;
    let finishReason: string | null = null;
    try {
      ({ finishReason } = await request.result);
    } catch (error) {
      if (!looped) throw toTaskError(error);
    }
    const parsed = looped || finishReason === "length" ? undefined : parseBatch(reply, texts);
    if (parsed) return parsed;
    console.warn(`Nook: a batch of ${texts.length} didn't check out; translating each text on its own`, reply);
    const each: (string | undefined)[] = [];
    for (const text of texts) {
      if (cancelled) throw new TaskError("Cancelled", "cancelled");
      const single = translate(text, options);
      current = single;
      const { text: translation } = await single.result;
      each.push(translation || undefined);
    }
    return each;
  })();
  return { result, cancel };
}
