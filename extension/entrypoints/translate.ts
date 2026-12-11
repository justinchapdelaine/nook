// The translator, injected into a frame by the service worker when the user
// picks Translate selection or Translate page (the click or shortcut grants
// activeTab). It is not declared for all pages. Injecting it again reuses a
// live copy. The injection's result says whether it is ready: false in a
// document that isn't a web page, such as an SVG or XML file, where Nook's
// panels can't be shown.
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import type { TranslatorMessage } from "../core/messages";
import { togglePageTranslation } from "../features/translate/page";
import { translateSelection } from "../features/translate/selection";

declare global {
  /** The listener of the copy injected first, kept so a later copy can replace it. */
  var __nookTranslator: ((message: TranslatorMessage) => boolean) | undefined;
}

export default defineUnlistedScript((): boolean => {
  // Only an HTML document makes HTML elements, which the panels are built from.
  if (!(document.createElement("div") instanceof HTMLDivElement)) return false;
  // A copy from before an extension reload stays in the page with a dead runtime, so a
  // new copy replaces its listener rather than relying on it. A live copy is reused.
  const previous = globalThis.__nookTranslator;
  if (previous) {
    try {
      if (chrome.runtime.onMessage.hasListener(previous)) return true;
    } catch {
      // The old runtime is gone; fall through and install a fresh listener.
    }
  }
  const listener = (message: TranslatorMessage): boolean => {
    if (message?.type === "translate:selection") {
      translateSelection(message.selectionText).catch((error: unknown) =>
        console.error("Nook: translating the selection failed", error),
      );
    } else if (message?.type === "translate:page") {
      togglePageTranslation().catch((error: unknown) => console.error("Nook: translating the page failed", error));
    }
    return false;
  };
  globalThis.__nookTranslator = listener;
  chrome.runtime.onMessage.addListener(listener);
  return true;
});
