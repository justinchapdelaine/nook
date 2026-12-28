// How much fits one request: the prompt and the longest reply allowed must
// fit the model's context window together (from models/models.json). There's no tokenizer to hand, so prompts are sized
// by a cautious estimate.
import { CONTEXT_WINDOW } from "../models";
import type { ChatMessage } from "../runtime/protocol";

/** Never ask for more than this many tokens in one reply. */
export const MAX_OUTPUT_TOKENS = 3072;

/** Room left in the window for the chat template and the estimate being low. */
const CONTEXT_MARGIN = 512;

/** Tokens (estimated) left in the context window (a family's, unless given) beside a prompt of `promptTokens` and a reply of up to `maxTokens`; below 0 when they don't fit. */
export const roomLeft = (promptTokens: number, maxTokens: number, contextWindow = CONTEXT_WINDOW) =>
  contextWindow - CONTEXT_MARGIN - promptTokens - maxTokens;

/** Whether a prompt of `promptTokens` (estimated) and a reply of up to `maxTokens` fit the context window (a family's, unless given). */
export const fitsContext = (promptTokens: number, maxTokens: number, contextWindow?: number) =>
  roomLeft(promptTokens, maxTokens, contextWindow) >= 0;

/**
 * A cautious guess at a text's token count: a token for every two ASCII
 * characters (English runs nearer four, but ids in addresses split finely),
 * one for each other character in the Basic Multilingual Plane (accented,
 * Cyrillic and CJK text often take one each), and two for anything past it,
 * such as emoji.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 128) ascii++;
    else other += code > 0xffff ? 2 : 1;
  }
  return Math.ceil(ascii / 2) + other;
}

/** The estimated tokens of a prompt's messages together. */
export const promptTokens = (messages: readonly ChatMessage[]) =>
  messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);

/** Text on one line, with single spaces. */
export const flatten = (text: string) => text.replace(/\s+/g, " ").trim();

/** Text on one line, cut to `max` characters (counted by code point, so an emoji is never split), for a short field in a prompt. */
export const oneLine = (text: string, max: number) => {
  const chars = [...flatten(text)];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};
