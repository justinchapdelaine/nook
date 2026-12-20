// The in-page script, injected into a frame by the service worker when the
// user picks Translate selection, Translate page or a Summarize action (the
// click or shortcut grants activeTab). It is not declared for all pages. Injecting it again reuses a
// live copy. The injection's result says whether it is ready: false in a
// document that isn't a web page, such as an SVG or XML file, where Nook's
// panels can't be shown.
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import type { InPageMessage } from "../core/messages";
import { summarizeTarget } from "../features/summarize/summarize";
import { togglePageTranslation } from "../features/translate/page";
import { translateSelection } from "../features/translate/selection";

declare global {
  /** The listener of the copy injected first, kept so a later copy can replace it. */
  var __nookInPage: ((message: InPageMessage) => boolean) | undefined;
}

export default defineUnlistedScript((): boolean => {
  // Only an HTML document makes HTML elements, which the panels are built from.
  if (!(document.createElement("div") instanceof HTMLDivElement)) return false;
  // A copy from before an extension reload stays in the page with a dead runtime, so a
  // new copy replaces its listener rather than relying on it. A live copy is reused.
  const previous = globalThis.__nookInPage;
  if (previous) {
    try {
      if (chrome.runtime.onMessage.hasListener(previous)) return true;
    } catch {
      // The old runtime is gone; fall through and install a fresh listener.
    }
  }
  const listener = (message: InPageMessage): boolean => {
    if (message?.type === "translate:selection") {
      translateSelection(message.selectionText).catch((error: unknown) =>
        console.error("Nook: translating the selection failed", error),
      );
    } else if (message?.type === "translate:page") {
      togglePageTranslation().catch((error: unknown) => console.error("Nook: translating the page failed", error));
    } else if (message?.type === "summarize") {
      summarizeTarget(message.target, message.selectionText).catch((error: unknown) =>
        console.error("Nook: summarizing failed", error),
      );
    }
    return false;
  };
  globalThis.__nookInPage = listener;
  chrome.runtime.onMessage.addListener(listener);
  return true;
});
