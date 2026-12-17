// The bubble: a small panel under the selected text, or pinned to the
// viewport's top corner for the whole page, that shows a translation or a
// summary as it streams in. It is one of Nook's in-page panels (panel.ts): a
// popover in a closed shadow root, with text in text nodes only.
import { openPanel } from "./panel";

const STYLE = `
.bubble {
  position: absolute;
  inset: auto;
  /* em, not rem: rem follows the web page's root font size. 100% is the page's width without its scrollbar. */
  max-inline-size: min(30em, calc(100% - 16px));
  max-block-size: 50vh;
  overflow: auto;
  padding: var(--nook-space-2) var(--nook-space-3) var(--nook-space-3);
  /* A note in the margin: an amber rule. */
  border-inline-start: 3px solid var(--nook-lamp);
  font: 15px/1.5 var(--nook-font-body);
}
/* Without a selection to sit by: in the top corner, clear of the page translation indicator in the bottom one, and there however the page scrolls. */
.bubble.pinned {
  position: fixed;
  inset: 16px 16px auto auto;
  max-inline-size: min(30em, calc(100% - 32px));
}
header {
  font-size: 12px;
  color: var(--nook-text-muted);
}
/* Centred on the status text as a flex item: vertical-align: middle set it a little low. */
.status.working {
  display: flex;
  align-items: center;
  gap: 6px;
}
.status.working::before {
  content: "";
  flex: none;
  inline-size: 6px;
  block-size: 6px;
  border-radius: 50%;
  background: var(--nook-lamp);
  box-shadow: 0 0 0 3px var(--nook-lamp-soft);
}
@media (prefers-reduced-motion: no-preference) {
  .status.working::before { animation: pulse 1.2s ease-in-out infinite; }
}
@keyframes pulse { 50% { opacity: 0.25; } }
.text {
  margin: var(--nook-space-1) 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.text:empty { display: none; }
`;

/** Gap between the selection and the bubble, and the least space kept from the viewport's edges. */
const GAP = 8;

export interface BubbleView {
  /** The line above the text: what is happening, or what happened. `working` adds a pulsing dot; `announce` is as in Panel.setStatus. */
  setStatus(text: string, working?: boolean, announce?: boolean): void;
  /** `lang` marks the text's language, for screen readers and fonts. */
  setText(text: string, lang?: string): void;
  close(): void;
}

/**
 * Opens a bubble next to `anchor` (a rectangle in viewport coordinates), or
 * pinned to the viewport's top corner without one, as for a whole page or a
 * selection in a form field. `label` names it for screen readers. `onClose`
 * runs once, however it closes.
 */
export function openBubble(anchor: DOMRect | undefined, label: string, onClose: () => void): BubbleView {
  let resize: ResizeObserver | undefined;
  const view = openPanel(anchor ? "bubble" : "bubble pinned", label, STYLE, () => {
    resize?.disconnect();
    removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPointer, true);
    onClose();
  });
  const { panel: bubble } = view;
  const text = document.createElement("p");
  text.className = "text";
  bubble.append(text);

  // Escape closes the bubble unless the page used it, say to close its own menu, as the
  // browser's own popups decide. It listens first, so a page that stops the event doesn't
  // keep it from Nook, and looks once the page has had its turn.
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") setTimeout(() => event.defaultPrevented || view.close());
  };
  const onPointer = (event: PointerEvent) => {
    if (!view.isInside(event)) view.close();
  };
  addEventListener("keydown", onKey, true);
  // A click elsewhere closes a bubble by a selection, as a new selection starts there. A pinned
  // one stays while the user reads and scrolls the page, which may take a long summary's while.
  if (anchor) document.addEventListener("pointerdown", onPointer, true);

  if (anchor) resize = placeNext(bubble, anchor);

  // A streamed reply calls these once per token, so leave the DOM alone when nothing
  // changed, and append to the text when it only grew.
  const body = text.appendChild(document.createTextNode(""));
  return {
    setStatus(value, working = false, announce = true) {
      view.setStatus(value, announce);
      view.status.classList.toggle("working", working);
    },
    setText(value, lang) {
      if (value.startsWith(body.data)) body.appendData(value.slice(body.data.length));
      else body.data = value;
      if (lang) text.lang = lang;
    },
    close: view.close,
  };
}

/**
 * Places the bubble under `anchor`, or above it when there is no room, and
 * again as it grows. Returns the observer that does it, to disconnect on close.
 */
function placeNext(bubble: HTMLElement, anchor: DOMRect): ResizeObserver {
  // Top-layer elements with position: absolute are placed against the
  // document, so the bubble scrolls with the text it belongs to. Fix the
  // anchor in document coordinates now, so placing it again after the page
  // scrolled still puts it next to the text. The page's area leaves out its
  // scrollbars, so the bubble never sits under one; only a standards-mode
  // page's root measures that area, so an old quirks-mode page uses the window.
  const root = document.compatMode === "CSS1Compat" ? document.documentElement : undefined;
  const opened = {
    scrollX,
    scrollY,
    width: root?.clientWidth ?? innerWidth,
    height: root?.clientHeight ?? innerHeight,
  };
  const place = () => {
    const { width, height } = bubble.getBoundingClientRect();
    const below = anchor.bottom + GAP;
    const fitsBelow = below + height <= opened.height - GAP || anchor.top - GAP - height < GAP;
    const top = fitsBelow ? below : anchor.top - GAP - height;
    const left = Math.max(GAP, Math.min(anchor.left, opened.width - width - GAP));
    bubble.style.top = `${top + opened.scrollY}px`;
    bubble.style.left = `${left + opened.scrollX}px`;
  };
  place();
  // Growing text can push the bubble past the bottom of the viewport; place it again as it grows.
  const resize = new ResizeObserver(place);
  resize.observe(bubble);
  return resize;
}
