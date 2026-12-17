// The text the user selected in a frame, for the features that work on it
// (Translate selection, Summarize selection), with where it is on screen.

/** What is selected, where, and the element around it. */
export interface Selected {
  text: string;
  /** The selection's rectangle in the viewport; undefined when it has none, as inside a form field. */
  anchor?: DOMRect;
  /** The element holding the selection, whose `lang` can help tell its language. */
  near: Element | null;
}

/** Text selected inside a focused text field, which the document's selection doesn't include. */
function fieldSelection(): string {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return "";
  const { selectionStart: start, selectionEnd: end } = field;
  // Inputs without text selection (such as checkboxes) report null.
  return start !== null && end !== null ? field.value.slice(start, end) : "";
}

/**
 * The selected text, trimmed: the document's selection, else a text field's,
 * else `fallbackText`, the browser's copy from a context menu click, used
 * when the frame's own selection is gone.
 */
export function readSelection(fallbackText = ""): Selected {
  const selection = getSelection();
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
  const text = (selection?.toString() || fieldSelection() || fallbackText).trim();
  const rect = range?.getBoundingClientRect();
  const container = range?.commonAncestorContainer;
  return {
    text,
    anchor: rect && (rect.width > 0 || rect.height > 0) ? rect : undefined,
    near: container instanceof Element ? container : (container?.parentElement ?? null),
  };
}
