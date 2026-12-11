// Translate selection: reads the selected text, works out its language, and
// streams its translation into a bubble under it.
import { getSettings } from "../../core/settings";
import { sameLanguage } from "../../core/tasks/language";
import type { Translation } from "../../core/tasks/translate";
import { MAX_INPUT_CHARS, translate } from "../../core/tasks/translate";
import type { BubbleView } from "./bubble";
import { openBubble } from "./bubble";
import { detectLanguage } from "./detect-language";
import { reportFailure } from "./failure";
import { languageLabel } from "./languages";
import { joinPieces, paragraphs, piecesOf } from "./segments";

/** Most text the bubble takes, about a page: longer text reads better translated in place with Translate page. */
const MAX_SELECTION_CHARS = 4000;

let current: BubbleView | undefined;

/** Text selected inside a focused text field, which the document's selection doesn't include. */
function fieldSelection(): string {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return "";
  const { selectionStart: start, selectionEnd: end } = field;
  // Inputs without text selection (such as checkboxes) report null.
  return start !== null && end !== null ? field.value.slice(start, end) : "";
}

export async function translateSelection(fallbackText = ""): Promise<void> {
  current?.close();
  const selection = getSelection();
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
  const text = (selection?.toString() || fieldSelection() || fallbackText).trim();
  const anchor = range?.getBoundingClientRect();
  // With nothing selected, or a selection inside a form field (which has no useful rectangle), show it near the top.
  const where = anchor && (anchor.width > 0 || anchor.height > 0) ? anchor : new DOMRect(innerWidth - 16, 16, 0, 0);

  let cancel: (() => void) | undefined;
  let closed = false;
  const bubble = openBubble(where, () => {
    closed = true;
    cancel?.();
    if (current === bubble) current = undefined;
  });
  current = bubble;

  if (!text) return bubble.setStatus("Select some text to translate first.");
  if (text.length > MAX_SELECTION_CHARS) {
    return bubble.setStatus("That's more text than Nook translates at once. Select up to about a page.");
  }

  bubble.setStatus("Translating…", true);
  const container = range?.commonAncestorContainer;
  const near = container instanceof Element ? container : (container?.parentElement ?? null);
  const [settings, { reliable, guess }] = await Promise.all([getSettings(), detectLanguage(text, near)]);
  const to = settings.targetLanguage;
  // Closed while the settings or the language were read: there is nothing to translate for.
  if (closed) return;
  // Only the text itself says it needs no translating: many sites set lang="en" whatever they say.
  if (reliable && sameLanguage(reliable, to)) return bubble.setStatus(`This is already in ${languageLabel(to)}.`);
  // A lang attribute naming the target says nothing about this text, and "from English to English" would hand it back.
  const from = guess && !sameLanguage(guess, to) ? guess : undefined;

  const fromLabel = from ? ` from ${languageLabel(from)}` : "";
  const working = `Translating${fromLabel}…`;
  bubble.setStatus(working, true);
  try {
    // One paragraph a request, streamed in order: sent whole, small models (0.8B often) merge paragraphs.
    let shown = "";
    let cut: Translation["cut"];
    let unsure = false;
    // The loading percentage is announced once, not at every step.
    let loading = false;
    for (const part of paragraphs(text)) {
      if (!part.trim()) {
        shown += part;
        continue;
      }
      // A paragraph too long for one request goes in pieces at sentence ends, as on a page.
      const pieces = part.length > MAX_INPUT_CHARS ? piecesOf(part, from) : [part];
      const finished: string[] = [];
      for (const piece of pieces) {
        const before = shown + (finished.length > 0 ? joinPieces([...finished, ""], to) : "");
        const job = translate(piece, {
          family: settings.model,
          priority: "user",
          from,
          to,
          checked: true,
          onLoading: (fraction) => {
            bubble.setStatus(`Loading the model… ${Math.round(fraction * 100)}%`, true, !loading);
            loading = true;
          },
          onText: (sofar) => {
            if (sofar) bubble.setStatus(working, true);
            bubble.setText(before + sofar, to);
          },
        });
        cancel = job.cancel;
        if (closed) job.cancel();
        const result = await job.result;
        finished.push(result.text);
        cut ??= result.cut;
        unsure ||= result.unsure === true;
      }
      shown += joinPieces(finished, to);
    }
    bubble.setText(shown, to);
    const done = `Translated${fromLabel}`;
    const note = {
      repetition: " (stopped early: the reply began repeating itself)",
      length: " (stopped at the length limit)",
    };
    const doubt = unsure ? " (it may not be fully translated)" : "";
    bubble.setStatus(cut ? `${done}${note[cut]}${doubt}` : `${done}${doubt}`);
  } catch (error) {
    await reportFailure(error, (status) => bubble.setStatus(status));
  }
}
