// The corner indicator for page translation: what is happening, a progress
// bar, and a button (Cancel while translating, Show original after). Like
// the selection bubble, it lives in a closed shadow root in the top layer,
// so page styles and scripts can't reach it, and its text goes into text
// nodes only.

const STYLE = `
.indicator {
  color-scheme: light dark;
  position: fixed;
  inset: auto 16px 16px auto;
  margin: 0;
  box-sizing: border-box;
  inline-size: max-content;
  max-inline-size: min(22rem, calc(100vw - 32px));
  padding: 8px 8px 8px 12px;
  border: 1px solid light-dark(#d0d4da, #44474e);
  border-radius: 10px;
  background: light-dark(#ffffff, #1f2024);
  color: light-dark(#1b1c1f, #e3e3e8);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
  font: 13px/1.4 system-ui, sans-serif;
  opacity: 0;
  transition-property: opacity, display, overlay;
  transition-duration: 0.15s;
  transition-behavior: allow-discrete;
}
.indicator:popover-open {
  opacity: 1;
  @starting-style { opacity: 0; }
}
.row { display: flex; align-items: center; gap: 8px; }
.status { flex: 1; }
progress {
  display: block;
  inline-size: 100%;
  margin-block-start: 6px;
  accent-color: light-dark(#1a62d6, #8ab4f8);
}
progress[hidden] { display: none; }
button {
  all: unset;
  display: grid;
  place-items: center;
  min-inline-size: 24px;
  min-block-size: 24px;
  padding-inline: 6px;
  border-radius: 6px;
  cursor: pointer;
  color: light-dark(#1a62d6, #8ab4f8);
  font-weight: 600;
}
button.close { color: inherit; font-size: 16px; font-weight: normal; line-height: 1; padding-inline: 0; }
button[hidden] { display: none; }
button:hover { background: light-dark(#eef0f3, #2e3036); }
button:focus-visible { outline: 2px solid light-dark(#1a62d6, #8ab4f8); outline-offset: 1px; }
`;

export interface IndicatorView {
  /** The status line. It is a polite live region, so set it at milestones, not on every block. */
  setStatus(text: string): void;
  /** Blocks done out of `total`; hides the bar when `total` is undefined. */
  setProgress(done: number, total?: number): void;
  /** The one action button, or none. */
  setAction(action?: { label: string; run(): void }): void;
  close(): void;
}

/** Opens the indicator in the page's corner. `onClose` runs once when the user closes it, or close() is called. */
export function openIndicator(onClose: () => void): IndicatorView {
  const host = document.createElement("div");
  host.style.setProperty("all", "initial", "important");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = STYLE;

  const panel = document.createElement("section");
  panel.className = "indicator";
  panel.setAttribute("popover", "manual");
  panel.setAttribute("aria-label", "Nook page translation");

  const row = document.createElement("div");
  row.className = "row";
  const status = document.createElement("span");
  status.className = "status";
  status.setAttribute("role", "status");
  const action = document.createElement("button");
  action.type = "button";
  action.className = "action";
  action.hidden = true;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "close";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.textContent = "×";
  row.append(status, action, closeButton);

  const bar = document.createElement("progress");
  bar.setAttribute("aria-label", "Translation progress");
  bar.hidden = true;
  panel.append(row, bar);
  root.append(style, panel);
  document.documentElement.append(host);
  panel.showPopover();

  let run: (() => void) | undefined;
  action.addEventListener("click", () => run?.());
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    host.remove();
    onClose();
  };
  closeButton.addEventListener("click", close);

  return {
    setStatus(text) {
      if (status.textContent !== text) status.textContent = text;
    },
    setProgress(done, total) {
      bar.hidden = total === undefined;
      if (total !== undefined) {
        bar.max = Math.max(total, 1);
        bar.value = done;
      }
    },
    setAction(next) {
      run = next?.run;
      action.hidden = !next;
      action.textContent = next?.label ?? "";
    },
    close,
  };
}
