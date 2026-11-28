// What every task shares: one connection to the model host per context, and
// host failures turned into reasons a feature can act on. Features see only
// TaskError, never the host or its protocol.
import { HostClient, HostRequestError } from "../runtime/client";
import type { HostErrorCode } from "../runtime/protocol";

let client: HostClient | undefined;
let openHost: (() => Promise<void>) | undefined;

/**
 * For the service worker, which opens the offscreen document itself: its own
 * messages never reach its listener. Call it before any task runs.
 */
export function openHostWith(open: () => Promise<void>): void {
  openHost = open;
}

export function hostClient(): HostClient {
  client ??= new HostClient(openHost);
  return client;
}

/** Why a task failed. `reason` is set when the feature can act on it. */
export class TaskError extends Error {
  constructor(
    message: string,
    readonly reason?: HostErrorCode,
  ) {
    super(message);
    this.name = "TaskError";
  }
}

export function toTaskError(error: unknown): TaskError {
  if (error instanceof TaskError) return error;
  if (error instanceof HostRequestError) return new TaskError(error.message, error.code);
  return new TaskError(error instanceof Error ? error.message : String(error));
}
