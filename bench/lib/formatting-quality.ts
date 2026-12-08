// Inline formatting through translation (E9): runs Nook's shipped page
// translation requests on sentences with a link and bold text marked by
// tags, and scores the fallbacks the plan weighed for replies that lose
// tags: strip them (plain text), put back dropped tags around unchanged
// words (repair), or translate the sentence again as separate runs. It
// imports the batch request, the reply check and the tag checks from
// `extension/`, so the numbers describe what Nook sends. Pure apart from
// the requests, so the unit tests run it in Node.

import { checkTags, repairTags, stripTags, tidyTags } from "../../extension/core/tasks/tags";
import type { BatchSender } from "../../extension/core/tasks/translate";
import {
  batchRequest,
  batchTranslations,
  cleanerFor,
  fitsBatch,
  maxTokensFor,
  translateRequest,
} from "../../extension/core/tasks/translate";
import { corpusChrf } from "./chrf";
import { checkRuns, stringArraySchema } from "./markers";
import type { ChatMessage } from "./protocol";
import { mean } from "./stats";

export type Send = (request: {
  messages: ChatMessage[];
  maxTokens: number;
  jsonSchema?: string;
}) => Promise<{ text: string; totalMs: number; finishReason?: string | null }>;

export interface FormattingItem {
  /** The text as Nook sends it, tags and all. */
  source: string;
  /** The same text without formatting. */
  plain: string;
  /** The text cut at every tag, for the runs fallback. */
  runs: string[];
  /** A reference translation of the plain text. */
  reference: string;
}

/** The page's own check that a translation isn't still in the source language (see translateBatch's `accept`). */
export type Accept = (translation: string, text: string) => Promise<boolean>;

/**
 * Translates texts as Nook's page translation does, through the same
 * batchTranslations: batches as fitsBatch makes them, and a batch whose
 * reply doesn't check out text by text. Returns the replies as written
 * (tags kept; "" for a text Nook would leave untranslated, which scores as
 * lost) and the time per text.
 */
async function translateAll(texts: readonly string[], from: string, to: string, send: Send, accept: Accept) {
  let ms = 0;
  const timed = async (request: Parameters<Send>[0], clean = (reply: string) => reply) => {
    const reply = await send(request);
    ms += reply.totalMs;
    return { text: clean(reply.text), cut: reply.finishReason === "length" };
  };
  const sender: BatchSender = {
    batch: (batch) => timed(batchRequest(batch, from, to)),
    single: (text) => timed(translateRequest(text, from, to), cleanerFor(text)),
  };
  const out: string[] = [];
  let batchesRedone = 0;
  for (let i = 0; i < texts.length; ) {
    const batch: string[] = [];
    while (i < texts.length && fitsBatch(batch, texts[i] as string)) batch.push(texts[i++] as string);
    const { translations, redone } = await batchTranslations(batch, to, sender, accept);
    out.push(...translations.map((t) => t ?? ""));
    if (redone) batchesRedone++;
  }
  return { out, msPerText: ms / texts.length, batchesRedone };
}

/** Runs E9 for one target language and returns its scores. */
export async function scoreFormatting(
  items: readonly FormattingItem[],
  from: string,
  to: string,
  runsPrompt: (runs: string[]) => ChatMessage[],
  send: Send,
  status: (message: string) => void,
  accept: Accept = async () => true,
) {
  status(`to ${to}: tagged`);
  const tagged = await translateAll(
    items.map((i) => i.source),
    from,
    to,
    send,
    accept,
  );
  status(`to ${to}: plain`);
  const plain = await translateAll(
    items.map((i) => i.plain),
    from,
    to,
    send,
    accept,
  );

  let kept = 0;
  let repairedCount = 0;
  const problems: Record<string, number> = {};
  const withRuns: string[] = [];
  const repairs: { source: string; reply: string; repaired: string }[] = [];
  const losses: { source: string; reply: string; problem: string }[] = [];
  let runsKept = 0;
  const runsMs: number[] = [];
  for (const [i, item] of items.entries()) {
    // Tags in another case or with spaces count as kept, as they do in Nook (see keepTags).
    const reply = tidyTags(tagged.out[i] ?? "");
    const check = checkTags(item.source, reply);
    if (check.ok) {
      kept++;
      withRuns.push(stripTags(reply));
      continue;
    }
    const repaired = repairTags(item.source, reply);
    if (repaired) {
      repairedCount++;
      if (repairs.length < 6) repairs.push({ source: item.source, reply, repaired });
    } else {
      problems[check.problem] = (problems[check.problem] ?? 0) + 1;
      if (losses.length < 6) losses.push({ source: item.source, reply, problem: check.problem });
    }
    status(`to ${to}: runs for text ${i + 1}`);
    const runs = await send({
      messages: runsPrompt(item.runs),
      maxTokens: maxTokensFor(item.plain) + 16 * item.runs.length,
      jsonSchema: stringArraySchema(item.runs.length),
    });
    runsMs.push(runs.totalMs);
    const runsCheck = checkRuns(runs.text, item.runs.length);
    if (runsCheck.ok) runsKept++;
    withRuns.push(runsCheck.ok ? runsCheck.plain : stripTags(reply));
  }
  const count = items.length;
  const references = items.map((i) => i.reference);
  return {
    count,
    // What each candidate keeps formatted: tags then plain = kept; tags, repair, plain = kept + repaired;
    // tags then runs = kept + runsKept.
    kept,
    repaired: repairedCount,
    lost: count - kept - repairedCount,
    problems,
    runsKept,
    chrf: {
      plain: corpusChrf(plain.out, references),
      tagged: corpusChrf(tagged.out.map(stripTags), references),
      taggedThenRuns: corpusChrf(withRuns, references),
    },
    msPerText: { plain: plain.msPerText, tagged: tagged.msPerText, runs: runsMs.length ? mean(runsMs) : null },
    batchesRedone: { plain: plain.batchesRedone, tagged: tagged.batchesRedone },
    repairs,
    losses,
  };
}
