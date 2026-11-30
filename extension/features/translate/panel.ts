// What Nook's two in-page panels share (the selection bubble and the page
// indicator): a host element in a closed shadow root, so the page's styles
// can't reach it and page scripts can't read it, a popover in the top layer,
// so it sits above the page whatever its z-indexes, and a top row with a
// status line and a close button. All text goes into text nodes: model
// output is never parsed as HTML.

const BASE_STYLE = `
.panel {
  color-scheme: light dark;
  margin: 0;
  box-sizing: border-box;
  inline-size: max-content;
  border: 1px solid light-dark(#d0d4da, #44474e);
  border-radius: 10px;
  background: light-dark(#ffffff, #1f2024);
  color: light-dark(#1b1c1f, #e3e3e8);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
  text-align: start;
  opacity: 0;
  transition-property: opacity, display, overlay;
  transition-duration: 0.15s;
  transition-behavior: allow-discrete;
}
.panel:popover-open {
  opacity: 1;
  @starting-style { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .panel { transition-duration: 0.05s; }
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.status { flex: 1; }
button {
  all: unset;
  display: grid;
  place-items: center;
  min-inline-size: 24px;
  min-block-size: 24px;
  border-radius: 6px;
  cursor: pointer;
  color: inherit;
}
button[hidden] { display: none; }
button.close { font-size: 16px; line-height: 1; }
button:hover { background: light-dark(#eef0f3, #2e3036); }
button:focus-visible { outline: 2px solid light-dark(#1a62d6, #8ab4f8); outline-offset: 1px; }
`;

export interface Panel {
  /** The popover element, already showing. */
  panel: HTMLElement;
  /** The top row: the status line, then anything added, then the close button. */
  row: HTMLElement;
  /** The status line, a polite live region: screen readers announce each change. */
  status: HTMLElement;
  /** Sets the status line, leaving it alone when the text is the same. */
  setStatus(text: string): void;
  /** Whether an event happened inside the panel. Outside the closed shadow root, events inside it seem to come from its host. */
  isInside(event: Event): boolean;
  /** Removes the panel; `onClose` runs once, however it closes. */
  close(): void;
}

/** Opens a panel, styled by `style` on top of the shared look; `className` names it for the styles and tests. */
export function openPanel(className: string, label: string, style: string, onClose: () => void): Panel {
  const host = document.createElement("div");
  // Keep the page's styles off the host element itself; the shadow root shields the rest.
  host.style.setProperty("all", "initial", "important");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = document.createElement("style");
  sheet.textContent = BASE_STYLE + style;

  const panel = document.createElement("section");
  panel.className = `panel ${className}`;
  panel.setAttribute("popover", "manual");
  panel.setAttribute("aria-label", label);

  const row = document.createElement("header");
  row.className = "row";
  const status = document.createElement("span");
  status.className = "status";
  status.setAttribute("role", "status");
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "close";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.textContent = "×";
  row.append(status, closeButton);
  panel.append(row);
  root.append(sheet, panel);
  document.documentElement.append(host);
  panel.showPopover();

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    host.remove();
    onClose();
  };
  closeButton.addEventListener("click", close);
  return {
    panel,
    row,
    status,
    setStatus(text) {
      if (status.textContent !== text) status.textContent = text;
    },
    isInside: (event) => event.composedPath().includes(host),
    close,
  };
}
