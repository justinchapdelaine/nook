// What Nook's two in-page panels share (the selection bubble and the page
// indicator): a host element in a closed shadow root, so the page's styles
// can't reach it and page scripts can't read it, a popover in the top layer,
// so it sits above the page whatever its z-indexes, and a top row with a
// status line and a close button. All text goes into text nodes: model
// output is never parsed as HTML. The look comes from Nook's design tokens
// (core/theme/tokens.css), loaded into each shadow root.
import TOKENS from "../theme/tokens.css?inline";
import { EDGE, joinCorner } from "./corner";

/** Widest a corner panel gets: 400px, or the viewport less its edges. Stacked panels all take it. */
const CORNER_WIDTH = `min(400px, calc(100% - ${2 * EDGE}px))`;

const BASE_STYLE = `
.panel {
  color-scheme: light dark;
  margin: 0;
  box-sizing: border-box;
  inline-size: max-content;
  border: 1px solid var(--nook-border-strong);
  border-radius: var(--nook-radius);
  background: var(--nook-surface);
  color: var(--nook-text);
  box-shadow: var(--nook-shadow);
  /* A note in the margin: an amber rule. */
  border-inline-start: 3px solid var(--nook-lamp);
  padding: var(--nook-space-2) var(--nook-space-2) var(--nook-space-2) var(--nook-space-3);
  text-align: start;
  transition: opacity var(--nook-duration) var(--nook-ease);
  @starting-style { opacity: 0; }
}
/*
 * In the bottom corner: one right edge and widest width for every panel
 * there; the corner stack (corner.ts) sets the bottom. A panel alone takes
 * the width of its content, so a short status stays small; panels stacked
 * there take one width, so a summary and the page translation indicator
 * line up. px, not em: the panels have different text sizes but one width.
 * 100% is the page's width without its scrollbar.
 */
.panel.corner {
  position: fixed;
  inset: auto ${EDGE}px auto auto;
  max-inline-size: ${CORNER_WIDTH};
}
.panel.corner.stacked { inline-size: ${CORNER_WIDTH}; }
/* With reduced motion the panel still fades in, which doesn't move; it only slides up without it. */
@media (prefers-reduced-motion: no-preference) {
  .panel {
    transition-property: opacity, translate;
    @starting-style { translate: 0 4px; }
  }
}
.row {
  display: flex;
  align-items: center;
  gap: var(--nook-space-2);
}
.status { flex: 1; }
button {
  all: unset;
  display: grid;
  place-items: center;
  min-inline-size: 24px;
  min-block-size: 24px;
  border-radius: var(--nook-radius);
  cursor: pointer;
  color: inherit;
}
button[hidden] { display: none; }
button.close { font-size: 16px; line-height: 1; color: var(--nook-text-muted); }
button:hover { background: var(--nook-accent-soft); color: var(--nook-text); }
button:focus-visible { outline: 2px solid var(--nook-focus); outline-offset: 1px; }
`;

export interface Panel {
  /** The popover element, already showing. */
  panel: HTMLElement;
  /** The top row: the status line, then anything added, then the close button. */
  row: HTMLElement;
  /** The status line. */
  status: HTMLElement;
  /** The close button, last in the top row. */
  closeButton: HTMLElement;
  /**
   * Sets the status line, leaving it alone when the text is the same.
   * Screen readers announce each change unless `announce` is false (for
   * one in a run of quick updates, such as a loading percentage); a string
   * is announced in place of the text.
   */
  setStatus(text: string, announce?: boolean | string): void;
  /** Whether an event happened inside the panel. Outside the closed shadow root, events inside it seem to come from its host. */
  isInside(event: Event): boolean;
  /** Removes the panel, and gives focus back to where it was if it was in the panel; `onClose` runs once, however it closes. */
  close(): void;
}

/**
 * Opens a panel, styled by `style` on top of the shared look; `className`
 * names it for the styles and tests. A panel opened `inCorner` sits in the
 * page's bottom corner, stacked with Nook's other panels there (corner.ts),
 * with their shared width and right edge.
 */
export function openPanel(
  className: string,
  label: string,
  style: string,
  onClose: () => void,
  { inCorner = false } = {},
): Panel {
  const host = document.createElement("div");
  // Keep the page's styles off the host element itself; the shadow root shields the rest.
  host.style.setProperty("all", "initial", "important");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = document.createElement("style");
  sheet.textContent = TOKENS + BASE_STYLE + style;

  const panel = document.createElement("section");
  panel.className = `panel ${className}${inCorner ? " corner" : ""}`;
  panel.setAttribute("popover", "manual");
  panel.setAttribute("aria-label", label);

  const row = document.createElement("header");
  row.className = "row";
  const status = document.createElement("span");
  status.className = "status";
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
  const leaveCorner = inCorner ? joinCorner(panel) : undefined;

  // Where focus came from when it first moved into the panel, to go back to when the panel closes.
  let focusFrom: HTMLElement | undefined;
  panel.addEventListener("focusin", (event) => {
    const from = event.relatedTarget;
    if (!focusFrom && from instanceof HTMLElement && !root.contains(from)) focusFrom = from;
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    const hadFocus = root.activeElement !== null;
    leaveCorner?.();
    host.remove();
    // Without preventScroll the page would jump back to that element, away from where the user has scrolled
    // to read; it still has focus, and the next key press brings it into view.
    if (hadFocus) focusFrom?.focus({ preventScroll: true });
    onClose();
  };
  closeButton.addEventListener("click", close);
  return {
    panel,
    row,
    status,
    closeButton,
    setStatus(text, announce = true) {
      if (status.textContent === text) return;
      status.textContent = text;
      // ariaNotify rather than a live region: a region made in the same task as its first text often isn't announced.
      if (announce === false) return;
      (panel as HTMLElement & { ariaNotify?(text: string): void }).ariaNotify?.(announce === true ? text : announce);
    },
    isInside: (event) => event.composedPath().includes(host),
    close,
  };
}
