// Translate selection: reads the selected text, works out its language, and
// streams its translation into a bubble under it.

import { reportFailure } from "../../core/panels/failure";
import { closeTaskBubble, finishedStatus, openTaskBubble } from "../../core/panels/task-bubble";
import { readSelection } from "../../core/selection";
import { getSettings } from "../../core/settings";
import type { Translation } from "../../core/tasks/translate";
import { MAX_INPUT_CHARS, translate } from "../../core/tasks/translate";
import { detectLanguage, sourceFor } from "./detect-language";
import { languageLabel } from "./languages";
import { joinPieces, paragraphs, piecesOf } from "./segments";

/** Most text the bubble takes, about a page: longer text reads better translated in place with Translate page. */
const MAX_SELECTION_CHARS = 4000;

export async function translateSelection(fallbackText = ""): Promise<void> {
  closeTaskBubble();
  const { text, anchor, near } = readSelection(fallbackText);
  // With nothing selected, or a selection inside a form field (which has no useful rectangle), it shows in the corner.
  const bubble = openTaskBubble(anchor, "Nook translation");

  if (!text) return bubble.setStatus("Select some text to translate first.");
  if (text.length > MAX_SELECTION_CHARS) {
    return bubble.setStatus("That's more text than Nook translates at once. Select up to about a page.");
  }

  bubble.setStatus("Translating…", true);
  const [settings, language] = await Promise.all([getSettings(), detectLanguage(text, near)]);
  const to = settings.targetLanguage;
  // Closed while the settings or the language were read: there is nothing to translate for.
  if (bubble.closed) return;
  const { already, from } = sourceFor(language, to);
  if (already) return bubble.setStatus(`This is already in ${languageLabel(to)}.`);

  const fromLabel = from ? ` from ${languageLabel(from)}` : "";
  const working = `Translating${fromLabel}…`;
  bubble.setStatus(working, true);
  try {
    // One paragraph a request, streamed in order: sent whole, small models (0.8B often) merge paragraphs.
    let shown = "";
    let cut: Translation["cut"];
    let unsure = false;
    for (const part of paragraphs(text)) {
      if (!part.trim()) {
        shown += part;
        continue;
      }
      // A paragraph too long for one request goes in pieces at sentence ends, as on a page.
      const pieces = part.length > MAX_INPUT_CHARS ? piecesOf(part, from) : [part];
      let paragraph = "";
      for (const piece of pieces) {
        const before = shown + (paragraph ? joinPieces([paragraph, ""], to) : "");
        const job = bubble.track(
          translate(piece, {
            family: settings.model,
            priority: "user",
            from,
            to,
            checked: true,
            onLoading: bubble.loading,
            onText: (sofar) => {
              if (sofar) bubble.setStatus(working, true);
              bubble.setText(before + sofar, to);
            },
          }),
        );
        const result = await job.result;
        paragraph = paragraph ? joinPieces([paragraph, result.text], to) : result.text;
        cut ??= result.cut;
        unsure ||= result.unsure === true;
      }
      shown += paragraph;
    }
    bubble.setText(shown, to);
    bubble.setStatus(finishedStatus(`Translated${fromLabel}`, cut, unsure && "it may not be fully translated"));
  } catch (error) {
    await reportFailure(error, (status) => bubble.setStatus(status), "Translation");
  }
}
