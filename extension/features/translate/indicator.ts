// The corner indicator for page translation: what is happening, a progress
// bar, and a button (Cancel while translating, Show original after). It is
// one of Nook's in-page panels (panel.ts): a popover in a closed shadow
// root, with text in text nodes only.
import { openPanel } from "./panel";

const STYLE = `
.indicator {
  position: fixed;
  inset: auto 16px 16px auto;
  max-inline-size: min(22rem, calc(100vw - 32px));
  padding: 8px 8px 8px 12px;
  font: 13px/1.4 system-ui, sans-serif;
}
progress {
  display: block;
  inline-size: 100%;
  margin-block-start: 6px;
  accent-color: light-dark(#1a62d6, #8ab4f8);
}
progress[hidden] { display: none; }
button.action {
  padding-inline: 6px;
  color: light-dark(#1a62d6, #8ab4f8);
  font-weight: 600;
}
`;

export interface IndicatorView {
  /** The status line. Screen readers announce each change, so set it when translating starts or ends, not on every block. */
  setStatus(text: string): void;
  /** Blocks done out of `total`; hides the bar when `total` is undefined. */
  setProgress(done: number, total?: number): void;
  /** The one action button, or none. */
  setAction(action?: { label: string; run(): void }): void;
  close(): void;
}

/** Opens the indicator in the page's corner. `onClose` runs once, when the user closes it or close() is called. */
export function openIndicator(onClose: () => void): IndicatorView {
  const view = openPanel("indicator", "Nook page translation", STYLE, onClose);
  const action = document.createElement("button");
  action.type = "button";
  action.className = "action";
  action.hidden = true;
  view.row.insertBefore(action, view.row.lastElementChild);
  const bar = document.createElement("progress");
  bar.setAttribute("aria-label", "Translation progress");
  bar.hidden = true;
  view.panel.append(bar);

  let run: (() => void) | undefined;
  action.addEventListener("click", () => run?.());
  return {
    setStatus: view.setStatus,
    setProgress(done, total) {
      bar.hidden = total === undefined;
      if (total !== undefined) {
        bar.max = Math.max(total, 1);
        bar.value = done;
      }
    },
    setAction(next) {
      // Focus on a button about to hide moves to the close button rather than being lost.
      if (!next && action.matches(":focus")) view.closeButton.focus();
      run = next?.run;
      action.hidden = !next;
      action.textContent = next?.label ?? "";
    },
    close: view.close,
  };
}
