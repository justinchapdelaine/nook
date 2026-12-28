// How the bench asks Nook's translation model, which has its maker's own
// prompt, in experiments written for chat models.
import { translatePrompt } from "../../extension/core/tasks/translate";
import { CODES, type Lang } from "./fixtures";
import type { BenchModel } from "./models";
import { translatePlain } from "./prompts";
import type { ChatMessage } from "./protocol";

/** How `model` is asked for a plain translation (E2 and E5). */
export const translationPrompt = (model: BenchModel): ((text: string, from: Lang, to: Lang) => ChatMessage[]) =>
  model.translationOnly ? (text, from, to) => translatePrompt(text, CODES[from], CODES[to]) : translatePlain;
