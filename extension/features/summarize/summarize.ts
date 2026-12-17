// Summarize selection and Summarize page: read the selected text or the
// page's article, and stream its summary into a bubble, under the selection
// or in the page's top corner.
import type { SummarizeTarget } from "../../core/messages";
import { reportFailure } from "../../core/panels/failure";
import { finishedStatus, openTaskBubble } from "../../core/panels/task-bubble";
import { readSelection } from "../../core/selection";
import { getSettings } from "../../core/settings";
import { summarize } from "../../core/tasks/summarize";
import { readPage } from "./article";

/** A selection shorter than this is about as short as its summary would be. */
const SHORT_CHARS = 250;

/** `selectionText` is the browser's copy of the selection, from a context menu click. */
export async function summarizeTarget(target: SummarizeTarget, selectionText = ""): Promise<void> {
  const selected = target === "page" ? undefined : readSelection(selectionText);
  // "either" is the selection when there is one, otherwise the page.
  if (selected && (target === "selection" || selected.text)) {
    const bubble = openTaskBubble(selected.anchor, "Nook summary");
    if (!selected.text) return bubble.setStatus("Select some text to summarize first.");
    if (selected.text.length < SHORT_CHARS) return bubble.setStatus("This is short already.");
    return show(bubble, "selection", selected.text);
  }
  const bubble = openTaskBubble(undefined, "Nook summary");
  bubble.setStatus("Summarizing…", true);
  const { title, text } = readPage();
  if (!text) return bubble.setStatus("There's no text on this page to summarize.");
  return show(bubble, "page", text, title);
}

/** Streams the summary of `text` into `bubble`. */
async function show(
  bubble: ReturnType<typeof openTaskBubble>,
  kind: "selection" | "page",
  text: string,
  title?: string,
): Promise<void> {
  const working = "Summarizing…";
  bubble.setStatus(working, true);
  const settings = await getSettings();
  if (bubble.closed) return;
  const to = settings.targetLanguage;
  try {
    const job = bubble.track(
      summarize(text, {
        kind,
        family: settings.model,
        to,
        title,
        onLoading: bubble.loading,
        onPart: (index, count) => bubble.setStatus(`Reading part ${index} of ${count}…`, true),
        onText: (sofar) => {
          if (sofar) bubble.setStatus(working, true);
          bubble.setText(sofar, to);
        },
      }),
    );
    const summary = await job.result;
    bubble.setText(summary.text, to);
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
