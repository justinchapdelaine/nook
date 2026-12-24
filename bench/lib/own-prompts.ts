// Translation requests for a model that only translates (Hy-MT3), which has
// its maker's own prompt: one user message, no system prompt, one text per
// request. Of the ways tried, it kept Nook's tags best with Nook's own tag
// rule in front (docs/bench-results.md).
import { fromWire, hasTags } from "../../extension/core/tasks/tags";
import { TAG_RULE } from "../../extension/core/tasks/translate";
import type { Lang } from "./fixtures";
import { LANGUAGE_NAMES } from "./fixtures";
import type { Send } from "./formatting-quality";
import type { BenchModel } from "./models";
import { translatePlain } from "./prompts";
import type { ChatMessage } from "./protocol";

/** `to` is the language's English name. The text's tags, if any, are written as Nook sends them (toWire). */
export function ownTranslate(text: string, to: string): ChatMessage[] {
  const rule = hasTags(fromWire(text)) ? `${TAG_RULE}\n\n` : "";
  return [
    {
      role: "user",
      content: `${rule}Translate the following text into ${to}. Note that you should only output the translated result without any additional explanation:\n\n${text}`,
    },
  ];
}

/** How `model` is asked for a plain translation (E2 and E5). */
export const translationPrompt = (model: BenchModel): ((text: string, from: Lang, to: Lang) => ChatMessage[]) =>
  model.translationOnly ? (text, _from, to) => ownTranslate(text, LANGUAGE_NAMES[to]) : translatePlain;

/**
 * `send` for Nook's translation requests (E9), asked the model's own way: a
 * batch goes one text at a time, and its replies come back as the JSON Nook
 * expects, with their times added up.
 */
export const oneTextEach =
  (send: Send, to: string): Send =>
  async ({ messages, maxTokens, jsonSchema }) => {
    const user = messages.at(-1)?.content ?? "";
    const one = (text: string) => send({ messages: ownTranslate(text, to), maxTokens });
    if (!jsonSchema) return one(user);
    const translations: Record<string, string> = {};
    let totalMs = 0;
    let finishReason: string | null | undefined = "stop";
    for (const [key, text] of Object.entries(JSON.parse(user) as Record<string, string>)) {
      const reply = await one(text);
      translations[key] = reply.text.trim();
      totalMs += reply.totalMs;
      if (reply.finishReason === "length") finishReason = "length";
    }
    return { text: JSON.stringify({ translations }), totalMs, finishReason };
  };
