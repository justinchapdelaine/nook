// What the user is told when the model can't load, with what to do next.
// Shared by the settings page and the translator, so both say the same.
import { lighterFamily } from "./models";
import type { HostErrorCode } from "./runtime/protocol";

/**
 * A sentence for a load failure the user can act on, or undefined for any
 * other. `family`, the chosen model, lets it suggest a lighter one.
 */
export function loadAdvice(reason: HostErrorCode | undefined, message: string, family?: string): string | undefined {
  if (reason === "gpu-memory") {
    const lighter = family === undefined ? undefined : lighterFamily(family);
    return (
      "The graphics card stopped while loading the model, most likely because it ran out of memory. Close other tabs or apps that use it and try again" +
      (lighter ? `, or switch to ${lighter.label} in Nook's settings.` : ".")
    );
  }
  if (reason === "no-space")
    return `There isn't enough free disk space: ${message.replace(/\.$/, "")}. Free some space and try again.`;
  if (reason === "network")
    return "The network connection failed. Check it and try again; the parts already downloaded are kept.";
  return undefined;
}
