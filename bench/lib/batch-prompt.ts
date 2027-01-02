// The prompts Nook translated with up to 0.10, when the model the user picks did the translating:
// one text with a system prompt, and page texts in batches held to a JSON schema. Nook now asks a
// translation model for one text at a time (extension/core/tasks/translate.ts); this stays as what
// E9 measures the chat models with.
import type { GenerateRequest } from "../../extension/core/runtime/protocol";
import { usable } from "../../extension/core/tasks/checked";
import { languageName } from "../../extension/core/tasks/language";
import { hasTags, stripTags, toWire } from "../../extension/core/tasks/tags";
import { cleanerFor, settleLines, TAG_RULE } from "../../extension/core/tasks/translate";
import type { ChatMessage } from "./protocol";
import { MAX_OUTPUT_TOKENS } from "./window-prompt";

// These token limits stay as they were, whatever Nook's own become.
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

/** The tag rule, only when there are tags. */
const tagRule = (texts: readonly string[]) => (texts.some(hasTags) ? ` ${TAG_RULE}` : "");

export function translatePrompt(text: string, from: string | undefined, to: string): ChatMessage[] {
  const source = from ? ` from ${languageName(from)}` : "";
  return [
    {
      role: "system",
      content: `Translate the user's text${source} to ${languageName(to)}. Reply in plain text with the translation only, without Markdown, notes, quotes or explanations.${tagRule([text])}`,
    },
    { role: "user", content: toWire(text) },
  ];
}

/** The request for one text on its own. */
export const translateRequest = (text: string, from: string | undefined, to: string) => ({
  messages: translatePrompt(text, from, to),
  maxTokens: maxTokensFor(text),
});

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
  const numbered = Object.fromEntries(keys(texts.length).map((key, i) => [key, toWire(texts[i] ?? "")]));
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

/** The request for a batch of texts. */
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

/** A reply as batchTranslations needs it: the text, and whether it was cut short. */
interface SentReply {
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
  /** Each text's first reply as the model wrote it, tags and all, even when the text was sent again; undefined when there was none. */
  replies: (string | undefined)[];
  /** Whether the batch reply was turned down and the texts sent one by one. */
  redone: boolean;
  /** How many texts with tags were sent again without them (see translateBlock). */
  retried: number;
}

/**
 * Translates a batch as Nook did, with the model behind `send`. A batch
 * whose reply doesn't check out, or has a translation `accept` turns down
 * (one still in the source language, see translated), is translated text by
 * text. Each text's translation is then settled as Nook still does.
 */
export async function batchTranslations(
  texts: readonly string[],
  to: string,
  send: BatchSender,
  accept: (translation: string, text: string) => Promise<boolean> = async () => true,
): Promise<BatchResult> {
  // The checks read the words, not the tags around them.
  const accepted = (translation: string, i: number) => accept(stripTags(translation), stripTags(texts[i] ?? ""));
  let batched: string[] | undefined;
  let redone = false;
  if (texts.length > 1) {
    const { text: reply, cut } = await send.batch(texts);
    batched = cut ? undefined : parseBatch(reply, texts, to);
    if (!batched || !(await Promise.all(batched.map(accepted))).every(Boolean)) {
      console.warn(`A batch of ${texts.length} didn't check out; translating each text on its own`, reply);
      batched = undefined;
      redone = true;
    }
  }
  const result: BatchResult = { translations: [], replies: [], redone, retried: 0 };
  for (const [i, text] of texts.entries()) {
    const alone = async (sent: string) => {
      const { text: reply, cut } = await send.single(sent, i);
      const ok = !cut && usable(stripTags(reply), stripTags(text), to) && (await accepted(reply, i));
      return ok ? reply : undefined;
    };
    // The batch's translation stands for the first reply to its text; only one sent again goes on its own.
    const replies: (string | undefined)[] = [];
    const [translation] = await settleLines([text], async (sent) => {
      const reply = sent === text && batched ? batched[i] : await alone(sent);
      replies.push(reply);
      return reply;
    });
    result.translations.push(translation);
    result.replies.push(replies[0]);
    if (replies.length > 1) result.retried++;
  }
  return result;
}
