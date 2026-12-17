// Summarize selection and Summarize page: read the selected text or the
// page's article, and stream its summary into a bubble, under the selection
// or in the page's top corner.
import type { BubbleView } from "../../core/panels/bubble";
import { openBubble } from "../../core/panels/bubble";
import { reportFailure } from "../../core/panels/failure";
import { readSelection } from "../../core/selection";
import { getSettings } from "../../core/settings";
import { type SummaryKind, summarize } from "../../core/tasks/summarize";
import { readPage } from "./article";

/** A selection shorter than this is about as short as its summary would be. */
export const SHORT_CHARS = 250;

/** What to summarize: "either" is the selection when there is one, otherwise the page. */
export type SummarizeTarget = SummaryKind | "either";

let current: BubbleView | undefined;

/** `selectionText` is the browser's copy of the selection, from a context menu click. */
export async function summarizeTarget(target: SummarizeTarget, selectionText = ""): Promise<void> {
  current?.close();
  const selected = target === "page" ? undefined : readSelection(selectionText);
  const kind: SummaryKind = target === "selection" || (target === "either" && selected?.text) ? "selection" : "page";

  let cancel: (() => void) | undefined;
  let closed = false;
  const where = kind === "selection" ? (selected?.anchor ?? "corner") : "corner";
  const bubble = openBubble(where, "Nook summary", () => {
    closed = true;
    cancel?.();
    if (current === bubble) current = undefined;
  });
  current = bubble;

  if (kind === "selection") {
    const length = selected?.text.length ?? 0;
    if (length === 0) return bubble.setStatus("Select some text to summarize first.");
    if (length < SHORT_CHARS) return bubble.setStatus("This is short already.");
  }

  const working = "Summarizing…";
  bubble.setStatus(working, true);
  const settings = await getSettings();
  if (closed) return;
  const { title, text } = kind === "page" ? readPage() : { title: undefined, text: selected?.text ?? "" };
  if (!text) return bubble.setStatus("There's no text on this page to summarize.");

  const to = settings.targetLanguage;
  // The loading percentage is announced once, not at every step.
  let loading = false;
  try {
    const job = summarize(text, {
      kind,
      family: settings.model,
      to,
      title,
      onLoading: (fraction) => {
        bubble.setStatus(`Loading the model… ${Math.round(fraction * 100)}%`, true, !loading);
        loading = true;
      },
      onPart: (index, count) => bubble.setStatus(`Reading part ${index} of ${count}…`, true),
      onText: (sofar) => {
        if (sofar) bubble.setStatus(working, true);
        bubble.setText(sofar, to);
      },
    });
    cancel = job.cancel;
    if (closed) job.cancel();
    const summary = await job.result;
    bubble.setText(summary.text, to);
    const notes = [
      summary.partial ? "of its start only: the page is very long" : "",
      summary.cut === "repetition" ? "stopped early: the reply began repeating itself" : "",
      summary.cut === "length" ? "stopped at the length limit" : "",
      summary.unsure ? "it may not read right" : "",
    ].filter(Boolean);
    const done = kind === "page" ? "Summary of the page" : "Summary of the selection";
    bubble.setStatus(`${done}${notes.length ? ` (${notes.join("; ")})` : ""}`);
  } catch (error) {
    await reportFailure(error, (status) => bubble.setStatus(status), "Summary");
  }
}
