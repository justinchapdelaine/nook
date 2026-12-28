// How the bench asks Nook's translation model, which takes one text per
// request in its maker's own prompt, in experiments written for chat models.
import { fromWire } from "../../extension/core/tasks/tags";
import { translatePrompt } from "../../extension/core/tasks/translate";
import type { Lang } from "./fixtures";
import type { Send } from "./formatting-quality";
import type { BenchModel } from "./models";
import { translatePlain } from "./prompts";
import type { ChatMessage } from "./protocol";

/** Nook's code for each fixture language. */
const CODES: Record<Lang, string> = {
  eng: "en",
  fra: "fr",
  deu: "de",
  spa: "es",
  jpn: "ja",
  zho: "zh",
  pol: "pl",
  ukr: "uk",
  vie: "vi",
  swh: "sw",
  tgl: "fil",
};

/** How `model` is asked for a plain translation (E2 and E5). */
export const translationPrompt = (model: BenchModel): ((text: string, from: Lang, to: Lang) => ChatMessage[]) =>
  model.translationOnly ? (text, from, to) => translatePrompt(text, CODES[from], CODES[to]) : translatePlain;

/**
 * `send` for E9's batch requests, asked as Nook asks its translation model:
 * a batch goes one text at a time, and its replies come back as the JSON the
 * batch expects, with their times added up. `from` and `to` are Nook's codes.
 */
export const oneTextEach =
  (send: Send, from: string, to: string): Send =>
  async ({ messages, maxTokens, jsonSchema }) => {
    const user = messages.at(-1)?.content ?? "";
    const one = (text: string) => send({ messages: translatePrompt(fromWire(text), from, to), maxTokens });
    if (!jsonSchema) return one(user);
    const translations: Record<string, string> = {};
    let totalMs = 0;
    let finishReason = "stop";
    for (const [key, text] of Object.entries(JSON.parse(user) as Record<string, string>)) {
      const reply = await one(text);
      translations[key] = reply.text.trim();
      totalMs += reply.totalMs;
      if (reply.finishReason === "length") finishReason = "length";
    }
    return { text: JSON.stringify({ translations }), totalMs, finishReason };
  };
