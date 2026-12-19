// Nook's panels in the page's bottom corner (the page translation indicator,
// a pinned bubble) stack upward in the order they opened, so none covers
// another, and move down again as one closes or shrinks. While more than one
// is there, each is marked "stacked", for the one width they then share.

/** Space from the viewport's edge, and between two panels. */
export const EDGE = 16;
const GAP = 8;

const stack: HTMLElement[] = [];
let resize: ResizeObserver | undefined;

function layout(): void {
  // All heights first, then all writes, so the browser lays the page out once and not once a panel.
  const heights = stack.map((panel) => panel.offsetHeight);
  let bottom = EDGE;
  stack.forEach((panel, i) => {
    panel.style.bottom = `${bottom}px`;
    bottom += (heights[i] ?? 0) + GAP;
  });
}

/** Marks the panels as stacked while there is more than one; only when one joins or leaves, so resizing doesn't loop. */
function markStacked(): void {
  for (const panel of stack) panel.classList.toggle("stacked", stack.length > 1);
}

/** Puts `panel` in the corner, above those already there. Returns what takes it out again. */
export function joinCorner(panel: HTMLElement): () => void {
  resize ??= new ResizeObserver(layout);
  stack.push(panel);
  resize.observe(panel);
  markStacked();
  layout();
  return () => {
    stack.splice(stack.indexOf(panel), 1);
    resize?.unobserve(panel);
    markStacked();
    layout();
  };
}
