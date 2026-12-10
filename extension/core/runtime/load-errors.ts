// Turns a failed WebLLM load into a HostError a client can explain, by the
// error's name and message, as the Engine contract asks (see engine.ts).
// Only webllm.ts uses it; another engine maps its own failures.
import { HostError } from "./engine";

/** The HostError for a known load failure, or `error` itself when it isn't one. */
export function explainLoadError(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof HostError) return error;
  // WebLLM reports a GPU device lost during a load this way. Running out of memory is the usual
  // cause, not the only one, so the advice says it may be that.
  if (error.name === "DeviceLostError") return new HostError("gpu-memory", error.message);
  // Cache Storage and IndexedDB both reject a write past the quota with this DOMException.
  // The browser's own wording is a sentence of its own, so the message is Nook's, in the form
  // the advice puts after a colon, like the host's check before a download.
  if (error.name === "QuotaExceededError") return new HostError("no-space", "the download filled the space allowed");
  // fetch() and Cache.add() reject with a TypeError when the network fails, and WebLLM's own
  // fetches throw "Network response was not ok" (its wording) for an error status.
  if (
    (error.name === "TypeError" && /failed to fetch|request failed|networkerror/i.test(error.message)) ||
    /network response was not ok/i.test(error.message)
  )
    return new HostError("network", error.message);
  return error;
}
