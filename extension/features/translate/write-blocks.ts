// Puts a block's translation in the page and takes it out again. Translation
// swaps the text of the block's own nodes and Show original swaps it back, so
// the page's elements, listeners and state are never rebuilt. Model output
// only ever goes into text nodes.
import type { TagNode, TagTree } from "../../core/tasks/tags";
import { checkTags, plainOf, stripTags } from "../../core/tasks/tags";
import { edges, spaceBetween } from "../../core/tasks/text";
import type { Block, Emptied, Line } from "./blocks";
import { childHolding } from "./elements";
import type { Gap, Part, Slot } from "./formatting";
import { isFixed, isSlot, isText, looseSpaces } from "./formatting";

/**
 * Puts a translation in a block, one text for each of its lines. A line that
 * kept its tags (see core/tasks/tags.ts) goes into the same formatted
 * elements: the text between each pair of tags into the first text there,
 * with the others emptied, so links keep working and bold text stays bold.
 * Where a translation has text with no node to hold it (between two links
 * that had none), a text node is added there.
 *
 * Without tags, a line with one text gets the translation in its place. A
 * line with several (inline formatting whose tags the translation lost)
 * keeps them, emptied, and gets the translation in one new text node placed
 * directly in the block, before the first of them, outside any formatting,
 * so the whole line doesn't turn bold or into a link.
 *
 * The line breaks between lines, and lines with nothing to translate, stay
 * as they are.
 */
export function setTranslation(block: Block, translations: readonly string[]): void {
  takeBack(block);
  const written = new Map<Part, string>();
  block.lines.forEach((line, i) => {
    for (const [place, text] of writesFor(block, line, translations[i] ?? "")) {
      if (place instanceof Text) place.data = text;
      else written.set(place, text);
    }
  });
  write(block, written);
}

/** Puts the original text in the block's nodes, but for the parts in `written`. Nodes in `except` are left alone. */
function write(block: Block, written: ReadonlyMap<Part, string>, except: ReadonlySet<Text> = new Set()): void {
  const parts = Map.groupBy(written.keys(), (part) => part.node);
  for (const [i, node] of block.nodes.entries()) {
    if (except.has(node)) continue;
    const original = block.originals[i] ?? "";
    let data = "";
    let end = 0;
    for (const part of parts.get(node) ?? []) {
      data += original.slice(end, part.start) + written.get(part);
      end = part.start + part.text.length;
    }
    node.data = data + original.slice(end);
  }
}

/** What goes in the page: a part's text, or that of a node Nook added. */
type Write = [Part | Text, string];

/** What each part of a line gets from its translation, in document order. Nodes it adds are put in the page at once, empty. */
function writesFor(block: Block, line: Line, translation: string): Write[] {
  const { format, parts } = line;
  const [first] = parts;
  if (!first) return [];
  const [lead] = edges(first.text);
  const [, trail] = edges(parts.at(-1)?.text ?? "");
  // A tag left empty is one placeTags couldn't place: its element is emptied, as with plain text. Only placeTags leaves
  // one empty on purpose, since keepTags turns down a reply with an empty tag.
  const check = format && checkTags(line.source, translation, { allowEmpty: true });
  // A page that moved or replaced an element in the line since it was collected gets the translation as plain text.
  if (format && check?.ok && inPlace(format)) {
    const writes = fill(block, line, format, check.tree);
    return writes.map(([place, text], i) => [
      place,
      `${i === 0 ? lead : ""}${text}${i === writes.length - 1 ? trail : ""}`,
    ]);
  }
  // The translation goes in whole, with its own spaces.
  empty(block, line.spaces);
  // Only tags Nook sent are stripped: a line with none may show text that looks like tags itself.
  const text = `${lead}${format ? stripTags(translation) : translation}${trail}`;
  const before = childHolding(block.element, first.node);
  // With the line before in the same node or element, a node added before that would show on the wrong line.
  if (parts.length === 1 || holds(before, line.start)) return parts.map((part) => [part, part === first ? text : ""]);
  const added = addNode(block, block.element, before);
  block.whole.set(added, line);
  return [[added, text], ...parts.map((part): Write => [part, ""])];
}

/** Puts an empty text node in the page, listed in the block so that takeBack removes it. */
function addNode(block: Block, parent: Element, before: Node | null): Text {
  const added = document.createTextNode("");
  parent.insertBefore(added, before);
  block.added.push(added);
  return added;
}

/**
 * Empties some of the page's spaces, listed in the block so that takeBack
 * puts them back. One that the page has since moved or written words in
 * stays.
 */
function empty(block: Block, spaces: readonly Text[]): void {
  for (const node of spaces) {
    if (node.data.trim() || !block.element.contains(node)) continue;
    const { data: text, parentNode: parent } = node;
    // Nodes Nook added are gone by the time it goes back.
    const isAdded = (each: Node | null) => each instanceof Text && block.added.includes(each);
    let { previousSibling: previous, nextSibling: next } = node;
    while (isAdded(previous)) previous = previous?.previousSibling ?? null;
    while (isAdded(next)) next = next?.nextSibling ?? null;
    block.emptied.set(node, { text, parent, previous, next });
    node.data = "";
  }
}

/**
 * Puts a space Nook emptied back, unless the page wrote in it. normalize(),
 * which search highlighters call, takes empty text nodes out of the page:
 * the space goes back in when the nodes it stood between still touch.
 */
function putBack(node: Text, { text, parent, previous, next }: Emptied, emptied: Block["emptied"]): void {
  if (node.data !== "") return;
  node.data = text;
  if (node.parentNode || !parent) return;
  // The spaces after it may be out of the page too, and go back after it.
  while (next instanceof Text && !next.parentNode && emptied.has(next)) next = emptied.get(next)?.next ?? null;
  const after = previous ? previous.nextSibling : parent.firstChild;
  if ((!previous || previous.parentNode === parent) && after === next) parent.insertBefore(node, next);
}

/** Takes out the nodes Nook added, but for those in `except`, and puts back the spaces it emptied. */
function takeBack(block: Block, except: ReadonlySet<Text> = new Set()): void {
  for (const node of block.added) if (!except.has(node)) node.remove();
  for (const [node, was] of block.emptied) putBack(node, was, block.emptied);
  block.added = [];
  block.emptied.clear();
  block.whole.clear();
}

/** Whether a line break is inside `node`, so that `node` has text on both of its sides. */
const holds = (node: Node | null, lineBreak: Node | undefined) =>
  lineBreak !== undefined && !!node?.contains(lineBreak);

/** Whether a slot's elements and text nodes are still where they were collected, so its translation can go in them. */
function inPlace(slot: Slot): boolean {
  return slot.children.every((child) =>
    isSlot(child)
      ? child.outer.parentNode === slot.inner && inPlace(child)
      : child.every((each) => !isText(each) || slot.inner.contains(each.node)),
  );
}

/**
 * Settles a run of the page's spaces: keeps the first when one is `needed`,
 * and empties the rest, since no-break spaces don't collapse and would pile
 * up. At an end of the slot all of them stay, as they may indent a line, and
 * so do those around something that stays (see Fixed in formatting.ts). Returns whether one
 * was kept next to the words (`beside` is its place in the run), which then
 * stands for the translation's own.
 */
function settleSpaces(block: Block, run: Gap, beside: 0 | -1, atEnd: boolean, needed: boolean): boolean {
  if (run.some(isFixed)) {
    const nearest = run.filter((each) => isFixed(each) || ("space" in each && each.space)).at(beside);
    return !!nearest && !(isFixed(nearest) && nearest.fixed === "");
  }
  const spaces = looseSpaces(run);
  if (!atEnd) empty(block, needed ? spaces.slice(1) : spaces);
  return spaces.length > 0 && (atEnd || needed);
}

/**
 * Matches a slot with its part of the translation, which checkTags found to
 * have the same tags in the same order, and lists what each text node gets,
 * in document order. The nodes it adds, and the page's spaces it empties
 * (see settleSpaces), change at once.
 */
function fill(block: Block, line: Line, slot: Slot, translated: TagTree | TagNode): Write[] {
  const gaps: Gap[] = [[]];
  const slots: Slot[] = [];
  for (const child of slot.children) {
    if (isSlot(child)) {
      slots.push(child);
      gaps.push([]);
    } else {
      gaps.at(-1)?.push(...child);
    }
  }
  const texts = [""];
  const tags: TagNode[] = [];
  for (const child of translated.children) {
    if (typeof child === "string") texts[texts.length - 1] += child;
    else {
      tags.push(child);
      texts.push("");
    }
  }
  /** Each tag's words. */
  const inTags = tags.map(plainOf);
  const writes: Write[] = [];
  gaps.forEach((gap, i) => {
    const child = slots[i];
    const tagged = tags[i];
    let text = texts[i] ?? "";
    let held = "";
    const parts = gap.filter(isText);
    // Text for several nodes goes in one directly in the slot, not in a plain span among them (see looksPlain in elements.ts): one that
    // keeps its few words on one line would then hold them all. With none, a node is added before them.
    let first: Part | Text | undefined =
      parts.length > 1 ? parts.find((p) => p.node.parentNode === slot.inner) : parts[0];
    if (!first && parts[0]) {
      const before = childHolding(slot.inner, parts[0].node);
      // Not before a span the line before ends in (see writesFor).
      first = holds(before, line.start) ? parts[0] : addNode(block, slot.inner, before);
    }
    const places = first instanceof Text ? [first, ...parts] : parts;
    // The page's spaces that are nodes of their own, such as a no-break space before a colon: those before the words,
    // those after, and those between the gap's texts. With no text there, the words go after its spaces, or before them
    // in the last gap, which has no tag after it to go before. Without words they are one run.
    const words = text.trim() !== "";
    const at = words && !child ? 0 : gap.length;
    const [from, to] = words && parts.length > 0 ? [gap.findIndex(isText), gap.findLastIndex(isText) + 1] : [at, at];
    const [left, right] = [inTags[i - 1], inTags[i]];
    // One space is needed where the translation has one, and where a model may have lost it (see spaceBetween), or between
    // two tags with words. Next to an empty tag, the text is as the model wrote it.
    const lost = words ? spaceBetween(left?.at(-1), text[0]) : left?.trim() && right?.trim();
    const atEnd = left === undefined || (!words && right === undefined);
    if (settleSpaces(block, gap.slice(0, from), -1, atEnd, /^\s/.test(text) || !!lost)) text = text.trimStart();
    empty(block, looseSpaces(gap.slice(from, to)));
    const lostAfter = spaceBetween(text.at(-1), right?.[0]);
    if (settleSpaces(block, gap.slice(to), 0, right === undefined, /\s$/.test(text) || lostAfter))
      text = text.trimEnd();
    // Code or a picture between two tags keeps the page's own spaces, whichever side they are on.
    if (!words && parts.length === 0 && gap.some(isFixed)) text = "";
    const previous = slots[i - 1];
    const last = writes.at(-1);
    if (first) {
      writes.push(...places.map((p): Write => [p, p === first ? text : ""]));
    } else if (words && child && holds(child.outer, line.start)) {
      // The element starts on the line before: text put before it would show there, so it goes in the element.
      held = text;
    } else if (words && !child && previous && last && holds(previous.outer, line.end)) {
      // The same for an element that goes on to the next line.
      last[1] += text;
    } else if (text) {
      // No node to hold it: one of its own.
      writes.push([addNode(block, slot.inner, child?.outer ?? previous?.outer.nextSibling ?? null), text]);
    }
    if (child && tagged) {
      const inside = fill(block, line, child, tagged);
      if (inside[0]) inside[0][1] = held + inside[0][1];
      writes.push(...inside);
    }
  });
  return writes;
}

/**
 * Puts the original text back in the block's own nodes and the spaces Nook
 * emptied, and removes the nodes it added. `except` holds nodes the page has
 * since rewritten itself, whose text stays as the page wrote it, in the
 * page. One that held a whole line stands for that line, whose own text then
 * stays empty.
 */
export function restoreOriginal(block: Block, except: ReadonlySet<Text> = new Set()): void {
  const stayEmpty = [...block.whole].flatMap(([node, line]) =>
    except.has(node) && node.isConnected ? line.parts : [],
  );
  write(block, new Map(stayEmpty.map((part) => [part, ""])), except);
  takeBack(block, except);
}
