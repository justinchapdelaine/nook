// Nook's panels in the page's bottom corner (the page translation indicator,
// a pinned bubble) stack upward in the order they opened, so none covers
// another, and move down again as one closes or shrinks.

/** Space from the viewport's edge, and between two panels. */
const EDGE = 16;
const GAP = 8;

const stack: HTMLElement[] = [];
let resize: ResizeObserver | undefined;

function layout(): void {
  let bottom = EDGE;
  for (const panel of stack) {
    panel.style.bottom = `${bottom}px`;
    bottom += panel.offsetHeight + GAP;
  }
}

/** Puts `panel` in the corner, above those already there. Returns what takes it out again. */
export function joinCorner(panel: HTMLElement): () => void {
  resize ??= new ResizeObserver(layout);
  stack.push(panel);
  resize.observe(panel);
  layout();
  return () => {
    const at = stack.indexOf(panel);
    if (at < 0) return;
    stack.splice(at, 1);
    resize?.unobserve(panel);
    layout();
  };
}
