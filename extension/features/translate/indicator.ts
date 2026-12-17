// The corner indicator for page translation: what is happening, a progress
// bar, and a button (Cancel while translating, Show original after). It is
// one of Nook's in-page panels (panel.ts): a popover in a closed shadow
// root, with text in text nodes only.
import { openPanel } from "../../core/panels/panel";

const STYLE = `
.indicator {
  position: fixed;
  /* The bottom is set by the corner stack (core/panels/corner.ts). */
  inset: auto 16px auto auto;
  /* em, not rem: rem follows the web page's root font size. 100% is the page's width without its scrollbar. */
  max-inline-size: min(27em, calc(100% - 32px));
  padding: var(--nook-space-2) var(--nook-space-2) var(--nook-space-2) var(--nook-space-3);
  font: 13px/1.4 var(--nook-font-body);
}
progress {
  display: block;
  inline-size: 100%;
  margin-block-start: var(--nook-space-2);
  accent-color: var(--nook-lamp);
}
progress[hidden] { display: none; }
button.action {
  padding-inline: var(--nook-space-2);
  color: var(--nook-accent);
  font-weight: 600;
}
`;

export interface IndicatorView {
  /**
   * The status line. Screen readers announce each change, so set it when
   * translating starts or ends, not on every block. Set the action first:
   * the announcement says when there is one.
   */
  setStatus(text: string): void;
  /** Blocks done out of `total`; hides the bar when `total` is undefined. */
  setProgress(done: number, total?: number): void;
  /** The one action button, or none. */
  setAction(action?: { label: string; run(): void }): void;
  close(): void;
}

/** Opens the indicator in the page's corner. `onClose` runs once, when the user closes it or close() is called. */
export function openIndicator(onClose: () => void): IndicatorView {
  const view = openPanel("indicator", "Nook page translation", STYLE, onClose, { inCorner: true });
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
    setStatus: (text) => view.setStatus(text, action.hidden ? true : `${text} Actions available.`),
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
