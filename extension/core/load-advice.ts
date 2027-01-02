// What the user is told when something fails, with what to do next when the
// model can't load.
// Shared by the setup and settings pages and the translator, so all say the same.
import { lighterFamily, type ModelFamily } from "./models";
import { HostRequestError } from "./runtime/client";
import type { HostErrorCode } from "./runtime/protocol";

/**
 * A sentence for a load failure the user can act on, or undefined for any
 * other. `family`, the chosen model, lets it suggest a lighter one, which
 * `where` says how to pick: "in Nook's settings", or "above" on that page.
 */
export function loadAdvice(
  reason: HostErrorCode | undefined,
  message?: string,
  family?: string,
  where = "in Nook's settings",
): string | undefined {
  if (reason === "no-webgpu")
    return "Translation, summaries and grouping by topic need WebGPU, which this browser or graphics card doesn't offer.";
  if (reason === "gpu-memory") {
    const lighter = family === undefined ? undefined : lighterFamily(family);
    return (
      "The graphics card stopped while loading the model, most likely because it ran out of memory. Close other tabs or apps that use it and try again" +
      (lighter ? `, or switch to the ${lighter.name} model ${where}.` : ".")
    );
  }
  if (reason === "no-space")
    return `There isn't enough free disk space${message ? `: ${message}` : ""}. Free some space and try again.`;
  if (reason === "network")
    return "The model's files couldn't be downloaded. Check the network connection and try again; the parts already downloaded are kept.";
  return undefined;
}

/** What a translation or summary says while it waits for a download. */
export const WAITING = "Waiting for Nook's AI model to finish downloading…";

/** The full pages' advice without WebGPU, with what still works. */
export const NO_WEBGPU = `${loadAdvice("no-webgpu")} You can still group tabs by site and close duplicate tabs.`;

/** What went wrong with `what`, in words: advice when the user can act on it, else that it failed and why. `where` is as in loadAdvice. */
export function explainFailure(what: string, error: unknown, family?: ModelFamily, where?: string): string {
  const message = error instanceof Error ? error.message : String(error);
  // Only a model the user picks has a lighter one to advise, so name the one that failed.
  const { code = undefined, model = family?.id } = error instanceof HostRequestError ? error : {};
  return loadAdvice(code, message, model, where) ?? `${what} failed: ${message}`;
}
