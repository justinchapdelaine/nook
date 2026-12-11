// translate() and translateBatch(): turn text into translation requests,
// stream the answers back through the shared host connection (see host.ts),
// and check them. Features call these and never see the model or the host.
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage, GenerateRequest, Priority } from "../runtime/protocol";
import { MAX_OUTPUT_TOKENS } from "./budget";
import { generate, type ReplyHandlers, TaskError } from "./host";
import { translated } from "./language";
import { findRepetition } from "./repetition";
import { inWrongScript } from "./scripts";
import { hasTags, keepTags, stripTags } from "./tags";

/** Reply tokens per source character: a token is at least one character in every language Nook offers, and a translation rarely runs past 1.5 times the source's length. */
const TOKENS_PER_CHAR = 1.5;
/** Reply tokens on top, for a short text's reply. */
const REPLY_BASE_TOKENS = 64;

/**
 * A token limit sized to the input, so a reply stuck repeating itself stops
 * soon.
 */
function maxTokensFor(text: string): number {
  return Math.min(MAX_OUTPUT_TOKENS, Math.ceil(text.length * TOKENS_PER_CHAR) + REPLY_BASE_TOKENS);
}

/**
 * Longest text one request takes: the most whose reply gets its full room
 * under MAX_OUTPUT_TOKENS. With that reply it fits the context window even
 * for Chinese or Japanese, a token a character (translate.test.ts checks
 * it against CONTEXT_WINDOW).
 */
export const MAX_INPUT_CHARS = Math.floor((MAX_OUTPUT_TOKENS - REPLY_BASE_TOKENS) / TOKENS_PER_CHAR);

const englishNames = new Intl.DisplayNames(["en"], { type: "language" });
const languageName = (code: string) => englishNames.of(code) ?? code;

/**
 * What the prompt says about tags (see tags.ts). Small models took "keep
 * every tag exactly as written" to cover the words inside a tag too, and
 * left linked words untranslated ("Africa du Nord"), so the rule says the
 * words are translated like any other. Nook Bench E9 compares it with
 * other wordings.
 */
export const TAG_RULE =
  "Some of the text has numbered tags such as <a1>…</a1> or <b2>…</b2> around words. Translate the words inside a tag like every other word, and put the tag around their translation. Copy each tag itself exactly, and don't add, remove or renumber tags.";

/** The tag rule, only when there are tags. */
const tagRule = (texts: readonly string[]) => (texts.some(hasTags) ? ` ${TAG_RULE}` : "");

export function translatePrompt(text: string, from: string | undefined, to: string): ChatMessage[] {
  const source = from ? ` from ${languageName(from)}` : "";
  return [
    {
      role: "system",
      content: `Translate the user's text${source} to ${languageName(to)}. Reply in plain text with the translation only, without Markdown, notes, quotes or explanations.${tagRule([text])}`,
    },
    { role: "user", content: text },
  ];
}

export interface TranslateOptions {
  /** The model family, from settings; a feature reads it once, so a whole selection or page uses one model. */
  family: string;
  priority: Priority;
  /** Source language, when known. */
  from?: string;
  to: string;
  /** Called with the whole translation so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
  /**
   * Checks the reply (see checksOut) and, when it doesn't check out, asks
   * once more, a little less strictly; the result is `unsure` if that one
   * doesn't either. For a reply shown as it streams, where no other
   * translation can stand in.
   */
  checked?: boolean;
}

export interface Translation {
  text: string;
  /** Set when the reply was cut short: it began repeating itself, or reached the token limit. */
  cut?: "repetition" | "length";
  /** Set when the reply, asked for twice, was still empty, in the wrong script or untranslated (see TranslateOptions.checked). */
  unsure?: boolean;
}

/**
 * Tidies a reply for `source`. Small models wrap titles in Markdown emphasis
 * even when asked not to, and Nook shows plain text, so asterisks the source
 * didn't have are dropped.
 */
export const cleanerFor = (source: string) =>
  source.includes("*") ? (reply: string) => reply.trim() : (reply: string) => reply.replaceAll("*", "").trim();

/** One translation request, stopped and kept up to the loop when the reply starts repeating itself. */
const guardedRequest = (
  request: Omit<GenerateRequest, "temperature">,
  source: string,
  options: Pick<ReplyHandlers, "onReply" | "onLoading">,
  temperature = 0,
) => generate({ ...request, temperature }, { ...options, stopAt: (reply) => findRepetition(reply, source) });

/** The temperature of a checked translation's second try: at 0 the same prompt gives the same reply. */
const RETRY_TEMPERATURE = 0.5;

/** Why a reply was cut short, as Translation tells it. */
const CUTS = { stop: undefined, length: "length", stopped: "repetition" } as const;

/** The request for one text, as translate() sends it (Nook Bench sends the same). */
export const translateRequest = (text: string, from: string | undefined, to: string) => ({
  messages: translatePrompt(text, from, to),
  maxTokens: maxTokensFor(text),
});

export function translate(text: string, options: TranslateOptions): PendingRequest<Translation> {
  const clean = cleanerFor(text);
  let current: PendingRequest<unknown> | undefined;
  let cancelled = false;
  const request = {
    family: options.family,
    priority: options.priority,
    ...translateRequest(text, options.from, options.to),
  };
  const handlers = { onLoading: options.onLoading, onReply: (reply: string) => options.onText?.(clean(reply)) };
  const ask = async (temperature: number): Promise<Translation> => {
    if (cancelled) throw new TaskError("Cancelled", "cancelled", { family: options.family });
    const pending = guardedRequest(request, text, handlers, temperature);
    current = pending;
    const { text: reply, finishReason } = await pending.result;
    return { text: clean(reply), cut: CUTS[finishReason] };
  };
  const result = (async () => {
    const first = await ask(0);
    if (!options.checked || (await checksOut(first.text, text, options.from, options.to))) return first;
    console.warn("Nook: a translation didn't check out; asking once more", first.text);
    const second = await ask(RETRY_TEMPERATURE);
    if (await checksOut(second.text, text, options.from, options.to)) return second;
    // Neither checks out: an empty second reply says less than the first.
    return { ...(second.text ? second : first), unsure: true };
  })();
  return {
    result,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}

/** Most texts one batch request takes (Nook Bench E6: 4 is about 15% faster per text than 1, with no loss). */
const BATCH_SIZE = 4;
/** Most text one batch carries, so its reply stays a few seconds long and well inside the token limit. */
export const MAX_BATCH_CHARS = 1200;

/** Whether `next` can join a batch that holds `texts`: at most BATCH_SIZE texts and MAX_BATCH_CHARS together, but a first text always fits. */
export function fitsBatch(texts: readonly string[], next: string): boolean {
  if (texts.length === 0) return true;
  if (texts.length >= BATCH_SIZE) return false;
  return texts.reduce((sum, text) => sum + text.length, next.length) <= MAX_BATCH_CHARS;
}

/** The numbers a batch's texts go by, "1" to the batch's size. */
const keys = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1));

/**
 * The texts go numbered, and each translation comes back under its text's
 * number. A plain array let small models slide translations into the next
 * text's place (seen on Wikipedia's front page); the number written before
 * each translation keeps it with its text.
 */
export function batchPrompt(texts: readonly string[], from: string | undefined, to: string): ChatMessage[] {
  const source = from ? ` from ${languageName(from)}` : "";
  const numbered = Object.fromEntries(keys(texts.length).map((key, i) => [key, texts[i]]));
  return [
    {
      role: "system",
      content:
        `Translate${source} to ${languageName(to)}. The user sends a JSON object of ${texts.length} separate texts from one web page, numbered 1 to ${texts.length}. ` +
        `Reply with JSON only, in this shape: {"translations":{"1":"...","2":"..."}}, with the translation of each text under the same number. ` +
        `Translate each text on its own, in plain text without Markdown, notes or explanations, and write every translation in ${languageName(to)}.${tagRule(texts)}`,
    },
    { role: "user", content: JSON.stringify(numbered) },
  ];
}

/** The reply's JSON schema: a translation under each text's number and no other, so a reply can't drop, merge or add texts. */
export function batchSchema(count: number): string {
  const numbers = keys(count);
  return JSON.stringify({
    type: "object",
    properties: {
      translations: {
        type: "object",
        properties: Object.fromEntries(numbers.map((key) => [key, { type: "string" }])),
        required: numbers,
        additionalProperties: false,
      },
    },
    required: ["translations"],
    additionalProperties: false,
  });
}

/**
 * Whether a text reads as running prose, which a translation always changes:
 * four words or more, mostly lower case. A list of names or a title, often
 * the same in every language, isn't.
 */
function prose(text: string): boolean {
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return words.length >= 4 && words.filter((w) => /^\P{L}*\p{Ll}/u.test(w)).length > words.length / 2;
}

/** Added to every length in misaligned, so short texts, such as a menu item, don't swing the ratio. */
const PAD = 12;
const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * Whether a batch's translations look misplaced. The schema fixes how many
 * there are, not which text each belongs to, and a small model sometimes
 * spreads one long text over the next texts' places, or hands a text back
 * untranslated. A translation far longer or shorter than its text,
 * compared with the batch as a whole (languages differ in length, so the
 * batch's own ratio is the yardstick), a sentence handed back as it
 * was, or a text whose numbers all went missing, sends the batch back to
 * be translated text by text.
 */
export function misaligned(translations: readonly string[], texts: readonly string[]): boolean {
  const length = (list: readonly string[]) => list.reduce((sum, t) => sum + t.length + PAD, 0);
  const overall = length(translations) / length(texts);
  return translations.some((translation, i) => {
    const text = texts[i] ?? "";
    const ratio = (translation.length + PAD) / (text.length + PAD) / overall;
    if (ratio < 1 / 2.5 || ratio > 2.5) return true;
    return (prose(text) && sameText(translation, text)) || lostNumbers(translation, text);
  });
}

/**
 * Numbers of three digits or more (years, counts), with the separator
 * between thousands taken out ("3 800", "3,800", "3’800"). Shorter ones are
 * left out: a century or a day of the month may come back as a Roman
 * numeral or a word. Expects text already through NFKC, which turns
 * full-width digits into ASCII and the narrow spaces into plain ones.
 */
const numbersIn = (text: string) =>
  new Set(text.replace(/(?<=(?<!\d)\d{1,3}(?:[ ,.'’]\d{3})*)[ ,.'’](?=\d{3}(?!\d))/g, "").match(/\d{3,}/g) ?? []);

/**
 * Whether a text with numbers (a year, a count) got a translation with
 * none of them. Numbers come through translation, so this is a text that
 * got another text's translation: on Wikipedia's front page a list item
 * for 1971 got the end of the line above it, of a length close enough to
 * pass the ratio. One number written another way (35.8万 for 358 000)
 * doesn't count while another one comes through.
 */
function lostNumbers(translation: string, text: string): boolean {
  const numbers = numbersIn(text.normalize("NFKC"));
  const written = translation.normalize("NFKC");
  // A language with digits of its own (Arabic, Persian, Hindi…) may write them in those, so the check can't tell.
  if (numbers.size === 0 || /(?![0-9])\p{Nd}/u.test(written)) return false;
  const kept = numbersIn(written);
  return ![...numbers].some((n) => kept.has(n));
}

/** Whether one translation of `text` can be used at all: not empty, and in the target language's script. */
const usable = (translation: string, text: string, to: string) =>
  translation !== "" && !inWrongScript(translation, text, to);

/** Whether a translation of `text` is usable and, when the source language is known, not still in it. */
async function checksOut(translation: string, text: string, from: string | undefined, to: string): Promise<boolean> {
  return usable(translation, text, to) && (!from || (await translated(translation, text, from, to)));
}

/**
 * A batch reply's translations, as the model wrote them, tags and all, or
 * undefined when it doesn't check out:
 * a number missing, a translation left empty, one written in another language's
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
  const translations = (parsed as { translations?: Record<string, unknown> } | null)?.translations;
  if (typeof translations !== "object" || translations === null) return undefined;
  const result = keys(texts.length).map((key, i) => {
    const t = translations[key];
    return typeof t === "string" ? cleanerFor(texts[i] ?? "")(t) : "";
  });
  // The checks read the words, not the tags around them.
  const plain = result.map(stripTags);
  const plainTexts = texts.map(stripTags);
  if (!plain.every((t, i) => usable(t, plainTexts[i] ?? "", to))) return undefined;
  return misaligned(plain, plainTexts) ? undefined : result;
}

/** As for translate(), with `from` one language for the whole batch. */
export type BatchOptions = Omit<TranslateOptions, "onText" | "checked">;

/**
 * The request for a batch of texts, as translateBatch sends it (Nook Bench
 * sends the same).
 */
export function batchRequest(
  texts: readonly string[],
  from: string | undefined,
  to: string,
): Pick<GenerateRequest, "messages" | "maxTokens" | "jsonSchema"> {
  return {
    messages: batchPrompt(texts, from, to),
    // Quotes, commas and the JSON around the texts take a few tokens each.
    maxTokens: Math.min(MAX_OUTPUT_TOKENS, maxTokensFor(texts.join("\n")) + 16 * texts.length),
    jsonSchema: batchSchema(texts.length),
  };
}

/** A reply as batchTranslations needs it: the text, and whether it was cut short (length limit or repetition). */
export interface SentReply {
  text: string;
  cut: boolean;
}

/** How batchTranslations reaches the model: the whole batch at once, or one text on its own (its reply cleaned as translate() cleans it). */
export interface BatchSender {
  batch(texts: readonly string[]): Promise<SentReply>;
  single(text: string, index: number): Promise<SentReply>;
}

/** What batchTranslations gives back for a batch. */
export interface BatchResult {
  /** Each text's translation as it goes in the page (see keepTags), or undefined when it failed. */
  translations: (string | undefined)[];
  /** Each text's first usable reply as the model wrote it, tags and all, even when the text was sent again; undefined when there was none. */
  replies: (string | undefined)[];
  /** Whether the batch reply was turned down and the texts sent one by one. */
  redone: boolean;
  /** How many texts with tags were sent again without them, because a tag took words with it (see droppedWords). */
  retried: number;
}

/**
 * The decisions behind translateBatch, with the model behind `send`, so
 * Nook Bench runs the same steps. `accept` is a further check on each
 * translation, that it isn't still in the source language (see
 * translated): a batch with a translation it turns down is translated text
 * by text, and a text whose own translation it turns down counts as failed.
 */
export async function batchTranslations(
  texts: readonly string[],
  to: string,
  send: BatchSender,
  accept: (translation: string, text: string) => Promise<boolean> = async () => true,
): Promise<BatchResult> {
  // The checks read the words, not the tags around them.
  const plainTexts = texts.map(stripTags);
  const accepted = (translation: string, i: number) => accept(stripTags(translation), plainTexts[i] ?? "");
  /** One text sent on its own, or undefined when its reply can't be used: cut short (it would lose the rest), unusable or turned down. */
  const alone = async (text: string, i: number) => {
    const { text: translation, cut } = await send.single(text, i);
    const ok = !cut && usable(stripTags(translation), plainTexts[i] ?? "", to) && (await accepted(translation, i));
    return ok ? translation : undefined;
  };
  let replies: (string | undefined)[] | undefined;
  let redone = false;
  if (texts.length > 1) {
    const { text: reply, cut } = await send.batch(texts);
    const parsed = cut ? undefined : parseBatch(reply, texts, to);
    if (parsed && (await Promise.all(parsed.map(accepted))).every(Boolean)) {
      replies = parsed;
    } else {
      console.warn(`Nook: a batch of ${texts.length} didn't check out; translating each text on its own`, reply);
      redone = true;
    }
  }
  if (!replies) {
    replies = [];
    for (const [i, text] of texts.entries()) replies.push(await alone(text, i));
  }
  const translations: (string | undefined)[] = [];
  let retried = 0;
  for (const [i, reply] of replies.entries()) {
    const kept = reply === undefined ? undefined : keepTags(texts[i] ?? "", reply);
    if (reply !== undefined && kept === undefined) {
      // The reply may have lost words with a tag: the text goes again without tags, and fails rather than miss words.
      console.warn("Nook: a reply left out a tag and maybe its words; translating the text again without tags", reply);
      retried++;
      const again = await alone(plainTexts[i] ?? "", i);
      // Tags a model writes into a reply to text with none are stripped, as for any such reply.
      translations.push(again === undefined ? again : keepTags(plainTexts[i] ?? "", again));
    } else translations.push(kept);
  }
  return { translations, replies, redone, retried };
}

/**
 * Translates separate texts, as many as fitsBatch allows, in one request,
 * the reply held to a translation under each text's number. A reply that
 * doesn't check out (cut off, stuck repeating itself, a translation left
 * empty, or one turned down by parseBatch or as untranslated)
 * is not retried as a batch: each text is then translated on its own, so
 * one bad reply costs a few small requests rather than the batch. A single
 * text goes straight to translate(). The result has one translation per
 * text, in order; a text whose own translation came back empty, cut short,
 * in the wrong script or untranslated (see translated) is undefined. A host failure rejects with TaskError.
 *
 * A text with tags (see tags.ts) gets its translation with the same tags,
 * or, when the reply dropped or moved some that repairTags can't put back,
 * with none: the translation then goes in as plain text. When a dropped tag
 * may have taken its words with it, the text is translated again without
 * tags. The checks see translations without their tags.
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
  const send: BatchSender = {
    batch: async (batch) => {
      const request = guardedRequest(
        { family: options.family, priority: options.priority, ...batchRequest(batch, options.from, options.to) },
        batch.join("\n"),
        { onLoading: options.onLoading },
      );
      current = request;
      const { text, finishReason } = await request.result;
      return { text, cut: finishReason !== "stop" };
    },
    single: async (text) => {
      if (cancelled) throw new TaskError("Cancelled", "cancelled");
      const single = translate(text, options);
      current = single;
      const { text: translation, cut } = await single.result;
      return { text: translation, cut: cut !== undefined };
    },
  };
  const { from, to } = options;
  const accept = from ? (translation: string, text: string) => translated(translation, text, from, to) : undefined;
  const result = batchTranslations(texts, to, send, accept).then(({ translations }) => translations);
  return { result, cancel };
}
