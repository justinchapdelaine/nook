// What the features that answer in a bubble (Translate selection, Summarize)
// do around their task: one bubble at a time, closing it cancels the task,
// the loading percentage is announced once, and the finished status names
// what went wrong with the reply, if anything.
import { WAITING } from "../load-advice";
import type { CheckedReply } from "../tasks/checked";
import { type BubbleView, openBubble } from "./bubble";

export interface TaskBubble extends BubbleView {
  /** Whether the bubble has closed; work that finds it closed has no one to show its result to. */
  readonly closed: boolean;
  /** Closing the bubble cancels `job`; a job started after it closed is cancelled at once. */
  track<T extends { cancel(): void }>(job: T): T;
  /** For a task's onLoading: shows that it waits for a download, or how far the model has loaded, announced the first time only, then the status from before. */
  loading(fraction: number | undefined): void;
}

let current: BubbleView | undefined;

/**
 * Closes the bubble open now, if any. Call it before reading the selection:
 * closing gives focus back to the text field the user came from, whose
 * selection is part of what is read.
 */
export function closeTaskBubble(): void {
  current?.close();
}

/** Opens a bubble as openBubble does, closing the one open before. */
export function openTaskBubble(anchor: DOMRect | undefined, label: string): TaskBubble {
  closeTaskBubble();
  let job: { cancel(): void } | undefined;
  let closed = false;
  let announced = false;
  let status: Parameters<BubbleView["setStatus"]> = [""];
  const view = openBubble(anchor, label, () => {
    closed = true;
    job?.cancel();
    if (current === view) current = undefined;
  });
  current = view;
  return {
    ...view,
    get closed() {
      return closed;
    },
    track(next) {
      job = next;
      if (closed) next.cancel();
      return next;
    },
    setStatus(...next) {
      status = next;
      view.setStatus(...next);
    },
    loading(fraction) {
      if (fraction === undefined) return view.setStatus(WAITING, true);
      if (fraction >= 1) return view.setStatus(status[0], status[1], false);
      view.setStatus(`Loading the model… ${Math.round(fraction * 100)}%`, true, !announced);
      announced = true;
    },
  };
}

const CUT_NOTES = {
  repetition: "stopped early: the reply began repeating itself",
  length: "stopped at the length limit",
} as const;

/**
 * A finished status: `done`, then in brackets why the reply was cut short,
 * if it was, and the other `notes` that apply.
 */
export function finishedStatus(done: string, cut: CheckedReply["cut"], ...notes: (string | false)[]): string {
  const all = [cut && CUT_NOTES[cut], ...notes].filter(Boolean);
  return all.length > 0 ? `${done} (${all.join("; ")})` : done;
}
