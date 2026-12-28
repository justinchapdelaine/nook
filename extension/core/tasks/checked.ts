// How a task asks for a reply it shows as it streams: stopped when it starts
// repeating itself, tidied, and, when it fails the task's check or loops where
// the task minds, asked for once more, a little warmer. Translate selection and summaries both ask this
// way.
import type { PendingRequest } from "../runtime/client";
import type { GenerateRequest } from "../runtime/protocol";
import { generate, type Reply, type ReplyHandlers, TaskError } from "./host";
import { findRepetition } from "./repetition";
import { inWrongScript } from "./scripts";

/** Sends one request and streams its reply; generate() unless a test passes its own. */
export type Sender = (request: GenerateRequest, handlers: ReplyHandlers) => PendingRequest<Reply>;

/**
 * One request, stopped and kept up to the loop when the reply starts
 * repeating itself (`source` may have runs of its own). Where `endAt` says
 * the reply has said all it should, it ends there as if the model had
 * stopped.
 */
function guardedRequest(
  request: Omit<GenerateRequest, "temperature">,
  source: string,
  handlers: Pick<ReplyHandlers, "onReply" | "onLoading"> & { endAt?(reply: string): number },
  temperature = 0,
  send: Sender = generate,
): PendingRequest<Reply> {
  let ended = false;
  const pending = send(
    { ...request, temperature },
    {
      ...handlers,
      stopAt: (reply) => {
        const loop = findRepetition(reply, source);
        if (loop >= 0) return loop;
        const end = handlers.endAt?.(reply) ?? -1;
        ended = end >= 0;
        return end;
      },
    },
  );
  return { ...pending, result: pending.result.then((reply) => (ended ? { ...reply, finishReason: "stop" } : reply)) };
}

/** The temperature of the second try: at 0 the same prompt gives the same reply. */
const RETRY_TEMPERATURE = 0.5;

/** Why a reply was cut short, as CheckedReply tells it. */
const CUTS = { stop: undefined, length: "length", stopped: "repetition" } as const;

export interface CheckedReply {
  text: string;
  /** Set when the reply was cut short: it began repeating itself, or reached the token limit. */
  cut?: "repetition" | "length";
  /** Set when the reply, asked for twice, still didn't check out. */
  unsure?: boolean;
}

export interface CheckedOptions {
  /** Tidies a reply, also each time it grows. */
  clean(reply: string): string;
  /** Whether a tidied reply can stand; with none, any can. */
  checksOut?(reply: string): boolean | Promise<boolean>;
  /** Whether a reply cut short because it looped is worth a second try too; left out, what came before the loop stands. */
  retryLoops?: boolean;
  /** Called with the whole tidied reply so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1, or undefined while the request waits for a download. */
  onLoading?(fraction: number | undefined): void;
  /**
   * Where the reply so far has said all it should, or -1: the reply ends
   * there, as if the model had stopped, and isn't marked as cut.
   */
  endAt?(reply: string): number;
}

/** Whether a reply can be used at all: not empty, and in a script that `to` or `source` allows. */
export const usable = (reply: string, source: string, to: string) => reply !== "" && !inWrongScript(reply, source, to);

/**
 * Asks for one reply to `request`, made from `source`. One that doesn't
 * check out, or loops where that counts, is asked for once more; if that one
 * is no good either, the better of the two stays, marked unsure, since
 * nothing else can stand in for it.
 * The first try is greedy (temperature 0), which keeps a small model to its
 * source; the second is at RETRY_TEMPERATURE.
 */
export function checkedRequest(
  request: Omit<GenerateRequest, "temperature">,
  source: string,
  options: CheckedOptions,
  send: Sender = generate,
): PendingRequest<CheckedReply> {
  let current: PendingRequest<Reply> | undefined;
  let cancelled = false;
  const handlers = {
    onLoading: options.onLoading,
    onReply: (reply: string) => options.onText?.(options.clean(reply)),
    endAt: options.endAt,
  };
  const ask = async (retry: boolean): Promise<CheckedReply> => {
    if (cancelled) throw new TaskError("Cancelled", "cancelled", { family: request.family });
    const temperature = retry ? RETRY_TEMPERATURE : 0;
    const pending = guardedRequest(request, source, handlers, temperature, send);
    current = pending;
    const { text, finishReason } = await pending.result;
    return { text: options.clean(text), cut: CUTS[finishReason] };
  };
  const result = (async () => {
    const { checksOut = () => true, retryLoops = false } = options;
    const looped = (reply: CheckedReply) => retryLoops && reply.cut === "repetition";
    const first = await ask(false);
    const firstReads = await checksOut(first.text);
    if (firstReads && !looped(first)) return first;
    console.warn("Nook: a reply didn't check out; asking once more", first.text);
    const second = await ask(true);
    const secondReads = await checksOut(second.text);
    if (secondReads && !looped(second)) return second;
    // Neither will do. Of two that only looped, the one that got further; otherwise the one that reads
    // right; and with none, the second, unless it's empty.
    const keepFirst = firstReads ? !secondReads || first.text.length >= second.text.length : !second.text;
    return { ...(keepFirst ? first : second), unsure: true };
  })();
  return {
    result,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}
