// What the user is told when the model can't load, with what to do next.
// Shared by the settings page and the translator, so both say the same.
import { lighterFamily } from "./models";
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
      (lighter ? `, or switch to ${lighter.label} ${where}.` : ".")
    );
  }
  if (reason === "no-space")
    return `There isn't enough free disk space${message ? `: ${message}` : ""}. Free some space and try again.`;
  if (reason === "network")
    return "The model's files couldn't be downloaded. Check the network connection and try again; the parts already downloaded are kept.";
  return undefined;
}
