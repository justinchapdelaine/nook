// What the user is told when a translation or a summary fails, shared by
// the bubble and the page indicator.

import { loadAdvice } from "../load-advice";
import type { OpenSetupMessage } from "../messages";
import { TaskError } from "../tasks/host";

/**
 * Shows why a task failed through `setStatus`, and opens the settings page
 * at the download step when the model isn't downloaded. A cancel shows
 * nothing, since the user asked for it. `what` names the task in a failure
 * with no advice, as in "Translation failed: …".
 */
export async function reportFailure(
  error: unknown,
  setStatus: (text: string) => void,
  what = "Translation",
): Promise<void> {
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
    setStatus(loadAdvice(reason, message, family) ?? `${what} failed: ${message}`);
  }
}
