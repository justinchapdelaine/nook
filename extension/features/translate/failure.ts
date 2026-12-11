// What the user is told when a translation fails, shared by the selection
// bubble and the page indicator.

import { loadAdvice } from "../../core/load-advice";
import type { OpenSetupMessage } from "../../core/messages";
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
    // The service worker may be restarting, or the extension reloaded: the message is then lost, not thrown at the page.
    await chrome.runtime
      .sendMessage({ type: "setup:open" } satisfies OpenSetupMessage)
      .catch((error: unknown) => console.warn("Nook: couldn't open the settings page", error));
  } else {
    const message = error instanceof Error ? error.message : String(error);
    const family = error instanceof TaskError ? error.family : undefined;
    setStatus(loadAdvice(reason, message, family) ?? `Translation failed: ${message}`);
  }
}
