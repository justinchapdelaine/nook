// Summarize selection and Summarize page: read the selected text or the
// page's article, and stream its summary into a bubble, under the selection
// or in the page's bottom corner.
import type { SummarizeTarget } from "../../core/messages";
import { reportFailure } from "../../core/panels/failure";
import { closeTaskBubble, finishedStatus, openTaskBubble, type TaskBubble } from "../../core/panels/task-bubble";
import { readSelection } from "../../core/selection";
import { getSettings } from "../../core/settings";
import { type SummaryKind, summarize } from "../../core/tasks/summarize";
import { readPage } from "./article";

/** A selection shorter than this is about as short as its summary would be. */
const SHORT_CHARS = 250;

/** `selectionText` is the browser's copy of the selection, from a context menu click. */
export async function summarizeTarget(target: SummarizeTarget, selectionText = ""): Promise<void> {
  closeTaskBubble();
  const selected = target === "page" ? undefined : readSelection(selectionText);
  // "either" is the selection when it is long enough to summarize, otherwise the page, so a word
  // left selected doesn't stand in the way of the page.
  if (selected && (target === "selection" || selected.text.length >= SHORT_CHARS)) {
    const bubble = openTaskBubble(selected.anchor, "Nook summary");
    if (!selected.text) return bubble.setStatus("Select some text to summarize first.");
    if (selected.text.length < SHORT_CHARS) return bubble.setStatus("This is short already.");
    return show(bubble, "selection", () => ({ text: selected.text }));
  }
  return show(openTaskBubble(undefined, "Nook summary"), "page", readPage);
}

/** Reads the text with `read` and streams its summary into `bubble`. */
async function show(
  bubble: TaskBubble,
  kind: SummaryKind,
  read: () => { text: string; title?: string },
): Promise<void> {
  const working = "Summarizing…";
  bubble.setStatus(working, true);
  try {
    const [settings, { text, title }] = await Promise.all([getSettings(), read()]);
    if (bubble.closed) return;
    if (!text) return bubble.setStatus("There's no text on this page to summarize.");
    const to = settings.targetLanguage;
    const job = bubble.track(
      summarize(text, {
        kind,
        family: settings.model,
        to,
        title,
        onLoading: bubble.loading,
        // Only the first part is announced, so a long page doesn't announce one step every few seconds.
        onPart: (index, count) => bubble.setStatus(`Reading part ${index} of ${count}…`, true, index === 1),
        onCombine: (index, count) => bubble.setStatus(`Combining notes, ${index} of ${count}…`, true, index === 1),
        onText: (sofar) => {
          if (sofar) bubble.setStatus(working, true);
          bubble.setLines(sofar, to);
        },
      }),
    );
    const summary = await job.result;
    bubble.setLines(summary.text, to);
    const done = kind === "page" ? "Summary of the page" : "Summary of the selection";
    bubble.setStatus(
      finishedStatus(
        done,
        summary.cut,
        summary.partial === true && "of its start only: the page is very long",
        summary.unsure === true && "it may not read right",
      ),
    );
  } catch (error) {
    await reportFailure(error, (status) => bubble.setStatus(status), "Summary");
  }
}
