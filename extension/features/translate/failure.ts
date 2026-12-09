// What the user is told when a translation fails, shared by the selection
// bubble and the page indicator.
import type { OpenSetupMessage } from "../../core/messages";
import { lighterFamily } from "../../core/models";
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
  } else if (reason === "gpu-memory") {
    const lighter = lighterFamily((await getSettings()).model);
    setStatus(
      "The graphics card ran out of memory loading the model. Close other tabs or apps that use it and try again" +
        (lighter ? `, or pick ${lighter.label} in Nook's settings.` : "."),
    );
  } else {
    setStatus(`Translation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
