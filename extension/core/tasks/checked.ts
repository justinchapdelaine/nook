// How a task asks for a reply it shows as it streams: stopped when it starts
// repeating itself, tidied, and, when a check is given and fails, asked for
// once more a little less strictly. Translate selection and summaries both
// ask this way.
import type { PendingRequest } from "../runtime/client";
import type { GenerateRequest } from "../runtime/protocol";
import { generate, type Reply, type ReplyHandlers, TaskError } from "./host";
import { findRepetition } from "./repetition";
import { inWrongScript } from "./scripts";

/** Sends one request and streams its reply; generate() unless a test passes its own. */
export type Sender = (request: GenerateRequest, handlers: ReplyHandlers) => PendingRequest<Reply>;

/** One request, stopped and kept up to the loop when the reply starts repeating itself (`source` may have runs of its own). */
export const guardedRequest = (
  request: Omit<GenerateRequest, "temperature">,
  source: string,
  handlers: Pick<ReplyHandlers, "onReply" | "onLoading"> & Pick<CheckedOptions, "endAt">,
  temperature = 0,
  send: Sender = generate,
) =>
  send(
    { ...request, temperature },
    {
      ...handlers,
      stopAt: (reply) => {
        const loop = findRepetition(reply, source);
        return loop >= 0 ? loop : (handlers.endAt?.(reply) ?? -1);
      },
    },
  );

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
  /** Whether a tidied reply can stand; with none, the first reply stands. */
  checksOut?(reply: string): boolean | Promise<boolean>;
  /** Called with the whole tidied reply so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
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
 * check out is asked for once more; if that one doesn't either, the better
 * of the two stays, marked unsure, since nothing else can stand in for it.
 */
export function checkedRequest(
  request: Omit<GenerateRequest, "temperature">,
  source: string,
  options: CheckedOptions,
  send: Sender = generate,
): PendingRequest<CheckedReply> {
  let current: PendingRequest<Reply> | undefined;
  let cancelled = false;
  const ask = async (temperature: number): Promise<CheckedReply> => {
    if (cancelled) throw new TaskError("Cancelled", "cancelled", { family: request.family });
    // Whether endAt, and not the repetition guard, stopped the reply.
    let ended = false;
    const { endAt } = options;
    const handlers = {
      onLoading: options.onLoading,
      onReply: (reply: string) => options.onText?.(options.clean(reply)),
      endAt:
        endAt &&
        ((reply: string) => {
          const at = endAt(reply);
          ended = at >= 0;
          return at;
        }),
    };
    const pending = guardedRequest(request, source, handlers, temperature, send);
    current = pending;
    const { text, finishReason } = await pending.result;
    return { text: options.clean(text), cut: ended ? undefined : CUTS[finishReason] };
  };
  const result = (async () => {
    const first = await ask(0);
    if (!options.checksOut || (await options.checksOut(first.text))) return first;
    console.warn("Nook: a reply didn't check out; asking once more", first.text);
    const second = await ask(RETRY_TEMPERATURE);
    if (await options.checksOut(second.text)) return second;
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
