// Translate page: translates the page's text in place, blocks on screen
// first, and puts the original back on Show original. Picking Translate
// page again while the page is translated, or being translated, shows the
// original.
//
// Blocks are queued here rather than in the host, so the order follows the
// user's scrolling: each request takes one text, from the waiting block
// nearest the viewport, and is "user" work when that block is on screen, so
// it goes ahead of (and stops) background work. At most two requests are out at
// once, so the GPU doesn't sit idle between them.

import { languageLabel } from "../../core/languages";
import { WAITING } from "../../core/load-advice";
import { reportFailure } from "../../core/panels/failure";
import { getSettings } from "../../core/settings";
import { detectReliably, SAMPLE_CHARS, sameLanguage } from "../../core/tasks/language";
import { needsAsking, placeWords, wordsToPlace } from "../../core/tasks/link-phrases";
import type { TranslateOptions } from "../../core/tasks/translate";
import { translateBlock } from "../../core/tasks/translate";
import type { Block } from "./blocks";
import { collectBlocksPaced } from "./blocks";
import { detectLanguage, sourceFor } from "./detect-language";
import type { IndicatorView } from "./indicator";
import { openIndicator } from "./indicator";
import type { Passage } from "./segments";
import { linesFrom, passagesOf } from "./segments";
import { restoreOriginal, setTranslation } from "./write-blocks";

const MAX_IN_FLIGHT = 2;
/** A text node the page rewrites more often than this (a clock, a counter) is left as the page wrote it. */
const MAX_REWRITES = 3;
/** Blocks whose language is detected at once, ahead of the next request. */
const DETECT_AHEAD = 16;

/** Translations made in this page so far, so repeated text, and translating the page again, cost nothing. */
const cache = new Map<string, readonly string[]>();
/** Most entries kept per text in a map, so a feed left translated for hours doesn't grow without end. */
const MAX_CACHED = 5000;
const cacheKey = (from: string | undefined, to: string, lines: readonly string[]) =>
  [from ?? "", to, ...lines].join("\n");
/** Puts `value` in `map` as its newest entry, letting the oldest go past MAX_CACHED. */
function remember<V>(map: Map<string, V>, key: string, value: V): V {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHED) map.delete(map.keys().next().value as string);
  return value;
}

interface Piece extends Passage {
  state: "waiting" | "sent" | "done";
  /** One for each of its lines, undefined for a line that failed. Not set until done. */
  translations?: readonly (string | undefined)[];
}

/** A line of a piece with tags still to put in place, waiting for their words to be translated on their own (see wordsToPlace). */
interface LinkWork {
  entry: Entry;
  piece: Piece;
  /** Which of the piece's lines it is. */
  line: number;
  source: string;
  from: string | undefined;
  /** The words of those tags that need translating on their own (see needsAsking), each with its key in the cache. */
  words: { text: string; key: string }[];
}

interface Entry {
  block: Block;
  /** The block's text, cut into pieces of whole lines, or of a sentence or more when a line is long (see passagesOf). */
  pieces: Piece[];
  /** The block's language when detection on it is reliable, else undefined; started when the block nears the front. */
  from?: Promise<string | undefined>;
  state: "pending" | "translated" | "failed" | "skipped";
  /** Pixels from the viewport when the queue was last sorted: 0 on screen, Infinity when not shown or not yet measured. */
  distance: number;
}

/** Whether some of an entry's text couldn't be translated, and stays as it was. */
const misses = ({ pieces }: Entry) => pieces.some((p) => p.translations?.some((each) => each === undefined));

/** The nodes that belong to a block only while its translation is in: those Nook added, and the page's spaces it emptied. */
const translationNodes = ({ added, emptied }: Block): Text[] => [...added, ...emptied.keys()];

let session: PageSession | undefined;
/** The indicator on the page, which a new session replaces rather than stacking another on it. */
let shown: IndicatorView | undefined;

export async function togglePageTranslation(): Promise<void> {
  if (session) {
    session.showOriginal();
    return;
  }
  session = new PageSession();
  await session.start();
}

class PageSession {
  /** Blocks still to translate, nearest the viewport first once sorted. */
  private queue: Entry[] = [];
  /** Set when scrolling or new blocks may have changed the queue's order. */
  private stale = true;
  /** How many blocks have a translation in, those the page has since removed included. */
  private translated = 0;
  /**
   * The translated blocks, for Show original, and some since let go of. Held
   * weakly, so a block the page removed for good, as a feed does, can be
   * freed; one the page keeps to show again stays, through `owner`.
   */
  private written: WeakRef<Entry>[] = [];
  private total = 0;
  private done = 0;
  private failed = 0;
  /** The entry each collected text node, or text node Nook added, belongs to. */
  private owner = new WeakMap<Text, Entry>();
  private rewrites = new WeakMap<Text, number>();
  /** How often the page has replaced each element's text with new text nodes. */
  private refills = new WeakMap<Element, number>();
  /** Each pulsing element's animation, and the entries being translated in it (text on both sides of an inner block is two). */
  private pulses = new Map<Element, { animation: Animation; entries: Set<Entry> }>();
  private requests = new Set<{ cancel(): void }>();
  /** Pieces whose links can still be put back, once no page text waits (see sendLinks). */
  private linkWork: LinkWork[] = [];
  /** Tag words sent to be translated on their own, whatever came back, so a piece never waits for one that failed. */
  private wordsSent = new Set<string>();
  /** Pieces whose links were put back since the page text was in, for the indicator. */
  private linksDone = 0;
  /** The page's changes made while the first blocks are collected, held until those blocks are known; undefined after. */
  private held: MutationRecord[] | undefined = [];
  /** Where the page added or changed text, waiting to be collected (see collectChanges). */
  private roots = new Set<Node>();
  private collecting = false;
  /** Each text's language when detection on it is reliable, so repeated text (a menu item) is detected once. */
  private languages = new Map<string, Promise<string | undefined>>();
  private observer = new MutationObserver((records) => {
    if (this.held) this.held.push(...records);
    else this.mutated(records);
  });
  private indicator: IndicatorView | undefined;
  private stopped = false;
  /** Set while requests wait for a download, which the indicator then says. */
  private waiting = false;
  private pumping = false;
  private pumpAgain = false;
  private to = "";
  private pageLanguage: string | undefined;
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private readonly markStale = () => {
    this.stale = true;
  };

  async start(): Promise<void> {
    shown?.close();
    // Closing it while translating stops translating; once done, the translation stays and the menu still restores it.
    const indicator = openIndicator(() => {
      this.indicator = undefined;
      if (shown === indicator) shown = undefined;
      if (!this.stopped) this.end();
    });
    this.indicator = indicator;
    shown = indicator;
    indicator.setStatus("Translating the page…");
    try {
      await this.begin();
    } catch (error) {
      if (!this.stopped) this.fail(error);
    }
  }

  /** Reads the settings and the page's language, then starts translating. */
  private async begin(): Promise<void> {
    // A document with no body, such as an SVG or XML file shown on its own, has no page text to translate.
    const { body } = document;
    if (!body) {
      this.end("This page has no text Nook can translate.");
      return;
    }
    // Watched from before the walk, so no change the page makes from here on is missed.
    this.observer.observe(body, { childList: true, subtree: true, characterData: true });
    const blocks = await collectBlocksPaced(body);
    if (this.stopped) return;
    let sample = "";
    for (const block of blocks) {
      if (sample.length >= SAMPLE_CHARS) break;
      sample += `${block.text}\n`;
    }
    const [settings, language] = await Promise.all([getSettings(), detectLanguage(sample, body)]);
    if (this.stopped) return;
    this.to = settings.targetLanguage;
    const { already, from } = sourceFor(language, this.to);
    this.pageLanguage = from;
    if (already) {
      this.end(`This page is already in ${languageLabel(this.to)}.`);
      return;
    }
    for (const block of blocks) this.add(block);
    // What the page changed meanwhile is handled now that the blocks it may have changed are known.
    const held = [...(this.held ?? []), ...this.observer.takeRecords()];
    this.held = undefined;
    this.mutated(held);
    addEventListener("scroll", this.markStale, { passive: true, capture: true });
    addEventListener("resize", this.markStale, { passive: true });
    void this.pump();
  }

  showOriginal(): void {
    this.end();
    if (session === this) session = undefined;
    // Written before the observer stops, so a change the page made just now is let go of first, not written over.
    this.write(() => {
      for (const ref of this.written) {
        const entry = ref.deref();
        if (entry?.state === "translated") restoreOriginal(entry.block);
      }
    });
    this.observer.disconnect();
    this.indicator?.close();
  }

  /**
   * Stops all work for good, and shows `status` (with Show original when
   * anything is translated). What is translated stays until showOriginal(),
   * which picking Translate page again runs; with nothing translated, picking
   * it again starts afresh.
   */
  private end(status?: string): void {
    if (this.stopped) return;
    this.stopped = true;
    // While anything is translated, the observer keeps watching, so text the page rewrites
    // meanwhile is never overwritten by Show original.
    if (this.translated === 0) {
      if (session === this) session = undefined;
      this.observer.disconnect();
    }
    removeEventListener("scroll", this.markStale, { capture: true });
    removeEventListener("resize", this.markStale);
    for (const request of this.requests) request.cancel();
    this.requests.clear();
    this.queue = [];
    this.linkWork = [];
    for (const { animation } of this.pulses.values()) animation.cancel();
    this.pulses.clear();
    if (status !== undefined) this.showDone(status);
  }

  /** Stops for good on a failure, and says why. */
  private fail(error: unknown): void {
    this.end("Translation stopped.");
    void reportFailure(error, (status) => this.indicator?.setStatus(status), "Translation");
  }

  /** The indicator once work is over: `status`, with Show original when anything is translated. */
  private showDone(status: string): void {
    this.indicator?.setProgress(0);
    this.indicator?.setAction(
      this.translated > 0 ? { label: "Show original", run: () => this.showOriginal() } : undefined,
    );
    this.indicator?.setStatus(status);
  }

  /**
   * Makes Nook's own changes to the page, which the observer must not take
   * for the page's: records already queued are handled first, and those the
   * change makes are dropped.
   */
  private write(change: () => void): void {
    this.flush();
    change();
    this.observer.takeRecords();
  }

  /** Handles the page's changes the observer has queued but not yet reported. */
  private flush(): void {
    const queued = this.observer.takeRecords();
    if (queued.length > 0) this.mutated(queued);
  }

  private add(block: Block): void {
    const pieces = passagesOf(block.lines, this.pageLanguage).map(
      (passage): Piece => ({ ...passage, state: "waiting" }),
    );
    // Measured when the queue is next sorted; until then it doesn't count as on screen.
    const entry: Entry = { block, pieces, state: "pending", distance: Number.POSITIVE_INFINITY };
    this.queue.push(entry);
    this.total++;
    this.stale = true;
    for (const node of block.nodes) this.owner.set(node, entry);
  }

  /** Marks an entry finished, and counts it. */
  private settle(entry: Entry, state: Exclude<Entry["state"], "pending">): void {
    if (entry.state !== "pending") return;
    entry.state = state;
    this.done++;
    if (state !== "skipped" && misses(entry)) this.failed++;
    if (state === "translated") {
      this.translated++;
      this.written.push(new WeakRef(entry));
    }
    this.unpulse(entry);
  }

  /** How far a block is from the viewport, in pixels: 0 when on screen, Infinity when not shown at all. */
  private static distance({ block }: Entry): number {
    if (!block.element.isConnected || !block.element.checkVisibility()) return Number.POSITIVE_INFINITY;
    const rect = block.element.getBoundingClientRect();
    if (rect.bottom < 0) return -rect.bottom;
    return Math.max(0, rect.top - innerHeight);
  }

  /** Sends requests until MAX_IN_FLIGHT are out or nothing waits, then brings the indicator up to date. */
  private async pump(): Promise<void> {
    // Asked again while sending, as when new blocks arrive just as the queue ran dry: go round once more.
    this.pumpAgain = true;
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.pumpAgain) {
        this.pumpAgain = false;
        while (!this.stopped && this.requests.size < MAX_IN_FLIGHT && (await this.sendNext()));
      }
    } finally {
      this.pumping = false;
    }
    this.update();
  }

  /**
   * Sends the next piece: a waiting one of the block nearest the viewport.
   * Pieces already in the cache are filled in on the way. False when
   * nothing is left to send.
   */
  private async sendNext(): Promise<boolean> {
    this.queue = this.queue.filter((e) => e.state === "pending" && e.pieces.some((p) => p.state === "waiting"));
    if (this.stale) {
      // One pass of layout reads, only when scrolling or new blocks changed the order.
      for (const entry of this.queue) entry.distance = PageSession.distance(entry);
      this.queue.sort((a, b) => a.distance - b.distance);
      this.stale = false;
    }
    for (const [i, entry] of this.queue.entries()) {
      // Skipping text already in the target language needs a reliable answer, which short text
      // often doesn't give; blocks are detected DETECT_AHEAD at a time, from the one being looked at.
      if (!entry.from) {
        for (const next of this.queue.slice(i, i + DETECT_AHEAD)) next.from ??= this.languageOf(next.block.text);
      }
      const detected = await entry.from;
      if (this.stopped) return false;
      // The page may have rewritten the block, or removed it, while its language was detected.
      if (entry.state !== "pending") continue;
      if (!entry.block.element.isConnected || (detected && sameLanguage(detected, this.to))) {
        this.settle(entry, "skipped");
        continue;
      }
      const from = detected ?? this.pageLanguage;
      for (const piece of entry.pieces) {
        if (piece.state !== "waiting") continue;
        const cached = cache.get(cacheKey(from, this.to, piece.lines));
        if (cached === undefined) {
          this.send(entry, piece, from);
          return true;
        }
        this.answer(entry, piece, from, cached);
      }
      this.finishIfDone(entry);
    }
    // Every entry has been looked at; those still pending have all their pieces out. Not kept, as the page may remove them.
    this.queue = [];
    return this.sendLinks();
  }

  /** Sends one piece to be translated. */
  private send(entry: Entry, piece: Piece, from: string | undefined): void {
    piece.state = "sent";
    this.pulse(entry);
    this.request(
      piece.lines,
      { priority: entry.distance === 0 ? "user" : "background", from },
      (translations) => {
        this.answer(entry, piece, from, translations);
        this.keep(piece, from);
        this.finishIfDone(entry);
        void this.pump();
      },
      (error) => this.fail(error),
    );
  }

  /** Sends lines to be translated, one of the requests out until it is answered. Calls neither `done` nor `failed` once stopped. */
  private request(
    lines: readonly string[],
    options: Pick<TranslateOptions, "priority" | "from">,
    done: (translations: (string | undefined)[]) => void,
    failed: (error: unknown) => void,
  ): void {
    const request = translateBlock(lines, { ...options, to: this.to, onLoading: this.loading });
    this.requests.add(request);
    request.result.then(
      (translations) => {
        this.requests.delete(request);
        if (!this.stopped) done(translations);
      },
      (error: unknown) => {
        this.requests.delete(request);
        if (!this.stopped) failed(error);
      },
    );
  }

  private readonly loading = (fraction: number | undefined): void => {
    if (this.stopped) return;
    this.waiting = fraction === undefined;
    if (fraction === undefined || fraction >= 1) {
      this.update();
      return;
    }
    this.indicator?.setProgress(fraction, 1);
    this.indicator?.setStatus("Loading the model…");
  };

  /** Puts a piece's translation in the cache, unless a line of it failed. */
  private keep({ lines, translations }: Piece, from: string | undefined): void {
    if (translations?.every((each) => each !== undefined))
      remember(cache, cacheKey(from, this.to, lines), translations);
  }

  /** Records a piece's translation. */
  private answer(
    entry: Entry,
    piece: Piece,
    from: string | undefined,
    translations: NonNullable<Piece["translations"]>,
  ): void {
    piece.state = "done";
    piece.translations = translations;
    this.queueLinks(entry, piece, from);
  }

  /**
   * Puts back the links (and other formatting) of pieces whose translation
   * lost its tags, and tells joined links apart (see wordsToPlace), once no
   * page text waits or is out: their tags' words are translated on their own
   * in background requests, and placeWords looks for
   * them in the piece's translation (see placeLinks). A piece waits until
   * each of its words has been sent; only one is out at a time, so a slot
   * stays free for text the page adds. False when there is nothing to send.
   */
  private sendLinks(): boolean {
    if (this.requests.size > 0) return false;
    this.placeLinks();
    const next = this.linkWork
      .flatMap(({ words, from }) => words.map((each) => ({ ...each, from })))
      .find(({ key }) => !this.isAsked(key));
    if (next === undefined) return false;
    const { text, from, key } = next;
    this.wordsSent.add(key);
    this.request(
      [text],
      { priority: "background", from },
      ([translation]) => {
        if (translation !== undefined) remember(cache, key, [translation]);
        void this.pump();
      },
      (error) => {
        // Links are a nicety: the text is already in, so a failure here only leaves this link out.
        console.warn("Nook: couldn't put a link back", error);
        void this.pump();
      },
    );
    return true;
  }

  /** Whether a tag's words, by their key, need no sending: they were sent, or their translation is known. */
  private isAsked(key: string): boolean {
    return this.wordsSent.has(key) || cache.has(key);
  }

  /** A text's language when detection on it is reliable, detected once per text. */
  private languageOf(text: string): Promise<string | undefined> {
    return this.languages.get(text) ?? remember(this.languages, text, detectReliably(text));
  }

  /** Where a tag's words translated on their own are cached, apart from page text that is the same words. */
  private wordKey(words: string, from: string | undefined): string {
    return cacheKey(`tag words ${from ?? ""}`, this.to, [words]);
  }

  /**
   * Queues a piece for sendLinks when its translation has tags still to put in
   * place (see wordsToPlace), or places them now when none of their words need
   * asking, before the translation goes in.
   */
  private queueLinks(entry: Entry, piece: Piece, from: string | undefined): void {
    for (const [line, source] of piece.lines.entries()) {
      const translation = piece.translations?.[line];
      if (translation === undefined) continue;
      const toPlace = wordsToPlace(source, translation);
      if (toPlace.length === 0) continue;
      const words = toPlace
        .filter((text) => needsAsking(text, translation))
        .map((text) => ({ text, key: this.wordKey(text, from) }));
      if (words.length > 0) this.linkWork.push({ entry, piece, line, source, from, words });
      else PageSession.place(piece, line, placeWords(source, translation, new Map()));
    }
  }

  /** Sets a line's translation to the one with its tags in place, if any could be placed. */
  private static place(piece: Piece, line: number, placed: string | undefined): boolean {
    if (placed === undefined) return false;
    piece.translations = piece.translations?.with(line, placed);
    return true;
  }

  /**
   * Places the tags of each queued piece whose words have all been sent
   * (translated, or failed), with those translations (see placeWords), and
   * writes each block that got any back again, once.
   */
  private placeLinks(): void {
    // The page's queued changes come first: one may have let go of a block here.
    this.flush();
    const work: LinkWork[] = [];
    const waiting: LinkWork[] = [];
    for (const each of this.linkWork) {
      if (each.entry.state !== "pending" && each.entry.state !== "translated") continue;
      (each.words.every(({ key }) => this.isAsked(key)) ? work : waiting).push(each);
    }
    this.linkWork = waiting;
    this.linksDone += work.length;
    const changed = new Set<Entry>();
    for (const { entry, piece, line, source, from, words } of work) {
      const translation = piece.translations?.[line];
      const alone = new Map(
        words.flatMap(({ text, key }) => {
          const [translated] = cache.get(key) ?? [];
          return translated === undefined ? [] : [[text, translated] as const];
        }),
      );
      const placed = translation === undefined ? undefined : placeWords(source, translation, alone);
      if (!PageSession.place(piece, line, placed)) continue;
      this.keep(piece, from);
      if (entry.state === "translated") changed.add(entry);
    }
    for (const entry of changed) this.writeTranslation(entry);
  }

  /** Forgets a translation's own nodes (see translationNodes), before it is written again or taken out. */
  private disown(block: Block): void {
    for (const node of translationNodes(block)) this.owner.delete(node);
  }

  /** Writes a block's translation from its pieces in the page. */
  private writeTranslation(entry: Entry): void {
    const lines = linesFrom(entry.pieces, entry.block.lines.length, this.to);
    this.write(() => {
      // Here, not before: write() first handles the page's queued changes, which looks up these nodes.
      this.disown(entry.block);
      setTranslation(entry.block, lines);
    });
    for (const node of translationNodes(entry.block)) this.owner.set(node, entry);
  }

  /** Puts a block's translation in once every piece is answered. */
  private finishIfDone(entry: Entry): void {
    if (entry.state !== "pending" || entry.pieces.some((p) => p.state !== "done")) return;
    // The page's queued changes come first: one may have let go of this very block.
    this.flush();
    if (entry.state !== "pending") return;
    if (entry.pieces.every((p) => p.translations?.every((each) => each === undefined))) {
      this.settle(entry, "failed");
      return;
    }
    this.writeTranslation(entry);
    this.settle(entry, "translated");
    const { element } = entry.block;
    if (!this.reducedMotion && element !== document.body) {
      element.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300, easing: "ease-out" });
    }
  }

  /**
   * Blocks being translated pulse gently; with reduced motion they are
   * dimmed instead. Text directly in the body doesn't, or the whole page
   * would.
   */
  private pulse(entry: Entry): void {
    const { element } = entry.block;
    if (element === document.body) return;
    const known = this.pulses.get(element);
    if (known) {
      known.entries.add(entry);
      return;
    }
    const keyframes = this.reducedMotion
      ? [{ opacity: 0.6 }, { opacity: 0.6 }]
      : [{ opacity: 1 }, { opacity: 0.5 }, { opacity: 1 }];
    const animation = element.animate(keyframes, { duration: 1600, iterations: Number.POSITIVE_INFINITY });
    this.pulses.set(element, { animation, entries: new Set([entry]) });
  }

  /** Stops an entry's pulse, once no other entry in the same element is still being translated. */
  private unpulse(entry: Entry): void {
    const { element } = entry.block;
    const pulse = this.pulses.get(element);
    if (!pulse?.entries.delete(entry) || pulse.entries.size > 0) return;
    pulse.animation.cancel();
    this.pulses.delete(element);
  }

  /** Brings the indicator up to date: the bar, and the status and button for translating or done. */
  private update(): void {
    if (this.stopped) return;
    const fromLabel = this.pageLanguage ? ` from ${languageLabel(this.pageLanguage)}` : "";
    if (this.done < this.total) {
      // The formatting bar counts from when the text is in, not links put back from the cache meanwhile.
      this.linksDone = 0;
      this.indicator?.setProgress(this.done, this.total);
      // setStatus leaves an unchanged status alone, so it isn't announced again.
      this.indicator?.setAction({ label: "Cancel", run: () => this.end(`Stopped.${this.failedNote()}`) });
      this.indicator?.setStatus(this.waiting ? WAITING : `Translating${fromLabel}…`);
      return;
    }
    // Links put back after the text is in (see sendLinks) show as work still going, as the panel's × stops them.
    const linksLeft = this.linkWork.length;
    if (linksLeft > 0) {
      this.indicator?.setProgress(this.linksDone, this.linksDone + linksLeft);
      this.indicator?.setAction({ label: "Show original", run: () => this.showOriginal() });
      this.indicator?.setStatus(this.waiting ? WAITING : "Formatting…");
      return;
    }
    // Blocks the page added may still be on their way (see collectChanges), which ends with an update.
    if (this.collecting) return;
    if (this.translated === 0 && this.failed === 0) this.showDone("Nothing on this page needed translating.");
    else this.showDone(`Translated${fromLabel}.${this.failedNote()}`);
  }

  private failedNote(): string {
    const n = this.failed;
    return n > 0 ? ` ${n} ${n === 1 ? "part" : "parts"} couldn't be translated.` : "";
  }

  /** Picks up text the page adds or changes while it is translated. */
  private mutated(records: MutationRecord[]): void {
    // The page may rewrite several nodes of one block at once; all of them are known before the block is let go of.
    const changed = new Map<Entry, Set<Text>>();
    const rewritten = (node: Text) => {
      const entry = this.owner.get(node);
      if (entry) changed.set(entry, (changed.get(entry) ?? new Set()).add(node));
      return entry;
    };
    for (const record of records) {
      if (record.type === "characterData") {
        const node = record.target as Text;
        const entry = rewritten(node);
        const count = (this.rewrites.get(node) ?? 0) + 1;
        this.rewrites.set(node, count);
        // The whole block is collected again, with the page's new text, so it isn't left half translated.
        if (count <= MAX_REWRITES) this.roots.add(entry?.block.element ?? node);
        continue;
      }
      let collect = true;
      if (record.removedNodes.length > 0 && [...record.addedNodes].some((n) => n instanceof Text)) {
        // The page replaced an element's text (textContent = ...), as a clock or "5 seconds ago" does
        // each tick; past MAX_REWRITES the element is left as the page writes it.
        const target = record.target as Element;
        const count = (this.refills.get(target) ?? 0) + 1;
        this.refills.set(target, count);
        collect = count <= MAX_REWRITES;
      }
      // Text taken out of a block lets go of the block, as rewriting it does. A node moved
      // elsewhere in the page isn't the page's new text: it still holds Nook's, which goes back.
      for (const node of record.removedNodes) {
        const entry = node instanceof Text ? this.owner.get(node) : undefined;
        if (!entry) continue;
        if (node.isConnected) changed.set(entry, changed.get(entry) ?? new Set());
        else rewritten(node as Text);
        if (collect) this.roots.add(entry.block.element);
      }
      if (collect) for (const node of record.addedNodes) this.roots.add(node);
    }
    // The page rewrote the text: Nook lets go of the block, as there is no longer an original to put back.
    for (const [entry, nodes] of changed) this.release(entry, nodes);
    // Once stopped, Nook only lets go of what the page rewrites; it translates nothing new.
    if (this.stopped) this.roots.clear();
    else void this.collectChanges();
  }

  /**
   * Collects the blocks where the page added or changed text, with the walk
   * giving way to the page as it goes, so a page that swaps a whole view at
   * once doesn't stall. A root inside another is walked with it.
   */
  private async collectChanges(): Promise<void> {
    if (this.collecting) return;
    this.collecting = true;
    try {
      while (!this.stopped && this.roots.size > 0) {
        const roots = [...this.roots].filter((root) => root.isConnected);
        this.roots.clear();
        const all = new Set(roots);
        const inAnother = (root: Node) => {
          for (let node = root.parentNode; node; node = node.parentNode) if (all.has(node)) return true;
          return false;
        };
        for (const root of roots.filter((root) => !inAnother(root))) {
          const blocks = await collectBlocksPaced(root, (node) => !this.owner.has(node));
          if (this.stopped) return;
          let added = false;
          for (const block of blocks) {
            // Text the page changed while the walk gave way isn't Nook's yet, so nothing let go of it:
            // its block goes round again as it is now, rather than going out with the old text.
            if (block.nodes.some((node, i) => !node.isConnected || node.data !== block.originals[i]))
              this.roots.add(block.element);
            else {
              this.add(block);
              added = true;
            }
          }
          if (added) void this.pump();
        }
      }
    } finally {
      this.collecting = false;
    }
    // A status put off while collecting (see update) is brought up to date.
    this.update();
  }

  /** Lets go of an entry the page rewrote, so its block's new text is counted afresh. `changed` holds the nodes the page wrote in. */
  private release(entry: Entry, changed: ReadonlySet<Text>): void {
    for (const node of entry.block.nodes) this.owner.delete(node);
    this.settle(entry, "skipped");
    if (entry.state === "translated") {
      this.translated--;
      this.restore(entry, changed);
    }
    if (entry.state !== "skipped" && misses(entry)) this.failed--;
    entry.state = "skipped";
  }

  /** Puts back what Nook wrote into a translated block the page rewrote, keeping what the page wrote. */
  private restore(entry: Entry, changed: ReadonlySet<Text>): void {
    this.disown(entry.block);
    // Nook's other text goes back to the original, and the block is translated again whole. A node Nook added that the
    // page wrote into stays, as the page's, and the text it stood for stays emptied, as the page sees it.
    this.write(() => restoreOriginal(entry.block, changed));
  }
}
