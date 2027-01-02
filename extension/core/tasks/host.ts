// What every task shares: one connection to the model host per context, one
// way to stream a reply, to compare texts and to run several requests as one,
// and host failures turned into reasons a feature can act on. Features see
// only the tasks and TaskError, never the host or its protocol.
import type { PendingRequest } from "../runtime/client";
import { HostClient, HostRequestError } from "../runtime/client";
import type { GenerateRequest, HostErrorCode } from "../runtime/protocol";

let client: HostClient | undefined;

/**
 * For the service worker, which opens the offscreen document itself: its own
 * messages never reach its listener. Call it before any task runs; it
 * replaces the client, so a task that ran before still can't keep a wrong one.
 */
export function openHostWith(open: () => Promise<void>): void {
  client = new HostClient(open);
}

function hostClient(): HostClient {
  client ??= new HostClient();
  return client;
}

/** Why a task failed. `reason` is set when the feature can act on it. */
export class TaskError extends Error {
  /** The model family the task asked for, when it got that far; advice about memory names a lighter one. */
  readonly family?: string;

  constructor(
    message: string,
    readonly reason?: HostErrorCode,
    options?: { family?: string; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "TaskError";
    this.family = options?.family;
  }
}

function toTaskError(error: unknown, family?: string): TaskError {
  if (error instanceof TaskError) return error;
  const reason = error instanceof HostRequestError ? error.code : undefined;
  return new TaskError(error instanceof Error ? error.message : String(error), reason, { family, cause: error });
}

/** One vector per text, in order: the closer two point, the more alike the texts. Rejects only with TaskError. */
export async function embed(texts: string[]): Promise<number[][]> {
  try {
    return await hostClient().request({ type: "embed", texts }).result;
  } catch (error) {
    throw toTaskError(error);
  }
}

/** A finished reply. */
export interface Reply {
  text: string;
  /** "length" when it reached the token limit, "stopped" when `stopAt` ended it, otherwise "stop". */
  finishReason: "stop" | "length" | "stopped";
}

export interface ReplyHandlers {
  /** Called with the whole reply so far each time it changes, "" when the host starts it over. */
  onReply?(reply: string): void;
  /** Called while the model loads, with a fraction from 0 to 1, or undefined while the request waits for a download. */
  onLoading?(fraction: number | undefined): void;
  /**
   * Checks the reply so far; where it returns 0 or more, the reply is cut
   * there and the request stopped, and the result is the reply up to that
   * point. Used to stop a reply stuck repeating itself.
   */
  stopAt?(reply: string): number;
}

/**
 * Streams one reply. Rejects only with TaskError: a host failure, or a
 * cancel (reason "cancelled"). A failure names the model it asked for.
 */
export function generate(request: GenerateRequest, handlers: ReplyHandlers = {}): PendingRequest<Reply> {
  let reply = "";
  let stopped = false;
  const sent = hostClient().request(
    { type: "generate", request },
    {
      onProgress: (_text, fraction) => handlers.onLoading?.(fraction),
      onWaiting: () => handlers.onLoading?.(undefined),
      onRestart: () => {
        reply = "";
        handlers.onReply?.("");
      },
      onDelta: (delta) => {
        if (stopped) return;
        reply += delta;
        const at = handlers.stopAt?.(reply) ?? -1;
        if (at >= 0) {
          reply = reply.slice(0, at);
          stopped = true;
          sent.cancel();
        }
        handlers.onReply?.(reply);
      },
    },
  );
  const result = sent.result.then(
    ({ finishReason }): Reply => {
      // The host ends a reply with "abort" only when it was cancelled before it finished.
      if (finishReason === "abort") throw new TaskError("Cancelled", "cancelled", { family: request.family });
      return { text: reply, finishReason };
    },
    (error: unknown): Reply => {
      // stopAt cancelled the reply itself; what came before is the answer.
      if (stopped) return { text: reply, finishReason: "stopped" };
      throw toTaskError(error, request.family);
    },
  );
  return { result, cancel: sent.cancel };
}

/** Starts one request of a task and gives its result. Rejects without starting it when the task was cancelled. */
type Step = <T>(start: () => PendingRequest<T>) => Promise<T>;

/**
 * A task that sends several requests, one after another, as one request:
 * `work` starts each through `step`, and a cancel stops the one under way
 * and keeps the next from starting.
 */
export function inSteps<T>(work: (step: Step) => Promise<T>): PendingRequest<T> {
  let cancelled = false;
  let current: PendingRequest<unknown> | undefined;
  const result = work(async (start) => {
    if (cancelled) throw new TaskError("Cancelled", "cancelled");
    const request = start();
    current = request;
    return request.result;
  });
  return {
    result,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}
