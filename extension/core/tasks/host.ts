// What every task shares: one connection to the model host per context, the
// model chosen in settings, one way to stream a reply, and host failures
// turned into reasons a feature can act on. Features see only the tasks and
// TaskError, never the host or its protocol.
import type { PendingRequest } from "../runtime/client";
import { HostClient, HostRequestError } from "../runtime/client";
import type { GenerateRequest, HostErrorCode } from "../runtime/protocol";
import { getSettings } from "../settings";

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

/** A finished reply. */
export interface Reply {
  text: string;
  /** "length" when it reached the token limit, "stopped" when `stopAt` ended it, otherwise "stop". */
  finishReason: "stop" | "length" | "stopped";
}

export interface ReplyHandlers {
  /** Called with the whole reply so far each time it changes, "" when the host starts it over. */
  onReply?(reply: string): void;
  /** Called while the model loads, with a fraction from 0 to 1. */
  onLoading?(fraction: number): void;
  /**
   * Checks the reply so far; where it returns 0 or more, the reply is cut
   * there and the request stopped, and the result is the reply up to that
   * point. Used to stop a reply stuck repeating itself.
   */
  stopAt?(reply: string): number;
}

/**
 * Streams one reply from `request.family`, or when it is left out, from the
 * model chosen in settings. Rejects only with TaskError: a host failure, or
 * a cancel (reason "cancelled").
 */
export function generate(
  request: Omit<GenerateRequest, "family"> & { family?: string },
  handlers: ReplyHandlers = {},
): PendingRequest<Reply> {
  let cancelled = false;
  let pending: PendingRequest<unknown> | undefined;
  let family: string | undefined;
  let reply = "";
  let stopped = false;
  const result = (async (): Promise<Reply> => {
    family = request.family ?? (await getSettings()).model;
    if (cancelled) throw new TaskError("Cancelled", "cancelled", { family });
    const sent = hostClient().request(
      { type: "generate", request: { ...request, family } },
      {
        onProgress: (_text, fraction) => handlers.onLoading?.(fraction),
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
    pending = sent;
    try {
      const { finishReason } = await sent.result;
      return { text: reply, finishReason: finishReason === "length" ? "length" : "stop" };
    } catch (error) {
      // stopAt cancelled the reply itself; what came before is the answer.
      if (stopped) return { text: reply, finishReason: "stopped" };
      throw error;
    }
  })().catch((error: unknown) => {
    throw toTaskError(error, family);
  });
  return {
    result,
    cancel: () => {
      cancelled = true;
      pending?.cancel();
    },
  };
}
