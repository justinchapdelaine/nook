// What the user is told when a translation fails, shared by the selection
// bubble and the page indicator.

import { loadAdvice } from "../../core/load-advice";
import type { OpenSetupMessage } from "../../core/messages";
import { getSettings } from "../../core/settings";
import { TaskError } from "../../core/tasks/host";

/**
 * Shows why a translation failed through `setStatus`, and opens the settings
 * page at the download step when the model isn't downloaded. A cancel shows
 * nothing, since the user asked for it.
 */
export async function reportFailure(error: unknown, setStatus: (text: string) => void): Promise<void> {
  const reason = error instanceof TaskError ? error.reason : undefined;
  if (reason === "cancelled") return;
  if (reason === "not-downloaded") {
    setStatus("Nook needs to download its language model first. Opening settings…");
    await chrome.runtime.sendMessage({ type: "setup:open" } satisfies OpenSetupMessage);
  } else if (reason === "no-webgpu") {
    setStatus("Translation needs WebGPU, which this browser or graphics card doesn't offer.");
  } else {
    const message = error instanceof Error ? error.message : String(error);
    // Settings are read only to suggest a lighter model, and never stop the message showing.
    const family = reason === "gpu-memory" ? (await getSettings().catch(() => undefined))?.model : undefined;
    setStatus(loadAdvice(reason, message, family) ?? `Translation failed: ${message}`);
  }
}
