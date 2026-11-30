// Translate page: translates the page's text in place, blocks on screen
// first, and puts the original back on Show original. Picking Translate
// page again while the page is translated, or being translated, shows the
// original.
//
// Blocks are queued here rather than in the host, so the order follows the
// user's scrolling: each request takes the waiting blocks nearest the
// viewport, and is "user" work when one of them is on screen, so it goes
// ahead of (and stops) background work. At most two requests are out at
// once, so the GPU doesn't sit idle between them.
import type { OpenSetupMessage } from "../../core/messages";
import { getSettings } from "../../core/settings";
import { TaskError } from "../../core/tasks/host";
import { translateBatch } from "../../core/tasks/translate";
import type { Block } from "./blocks";
import { collectBlocks, restoreOriginal, setTranslation } from "./blocks";
import type { IndicatorView } from "./indicator";
import { openIndicator } from "./indicator";
import { detectLanguage, detectReliably, sameLanguage } from "./language";
import { languageLabel } from "./languages";
import { fitsBatch, joinPieces, piecesOf } from "./segments";

const MAX_IN_FLIGHT = 2;
/** A text node the page rewrites more often than this (a clock, a counter) is left as the page wrote it. */
const MAX_REWRITES = 3;
/** Text read to work out the page's language. */
const SAMPLE_CHARS = 2000;

/** Translations made in this page so far, so repeated text, and translating the page again, cost nothing. */
const cache = new Map<string, string>();
const cacheKey = (from: string | undefined, to: string, text: string) => `${from ?? ""}\n${to}\n${text}`;

type PieceState = "waiting" | "sent" | "done";

interface Entry {
  block: Block;
  /** The block's text, cut into pieces of a sentence or more when it is long. */
  pieces: string[];
  states: PieceState[];
  /** Each piece's translation; undefined for a piece whose translation failed. */
  translations: (string | undefined)[];
  /** The block's language when detection on it is reliable; null when it isn't, and the page's language counts. */
  from?: string | null;
  state: "pending" | "translated" | "failed" | "skipped";
}

let session: PageSession | undefined;

export async function togglePageTranslation(): Promise<void> {
  if (session) {
    session.showOriginal();
    return;
  }
  session = new PageSession();
  await session.start();
}

class PageSession {
  private entries: Entry[] = [];
  /** The entry each collected text node belongs to. */
  private owner = new WeakMap<Text, Entry>();
  /** The text Nook last put in each node, to tell its own changes from the page's. */
  private written = new WeakMap<Text, string>();
  private rewrites = new WeakMap<Text, number>();
  private pulses = new Map<Element, Animation>();
  private requests = new Set<{ cancel(): void }>();
  private observer = new MutationObserver((records) => this.mutated(records));
  private indicator: IndicatorView | undefined;
  private phase: "starting" | "working" | "done" | "stopped" = "starting";
  private pumping = false;
  private to = "";
  private family = "";
  private pageLanguage: string | undefined;
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  async start(): Promise<void> {
    this.indicator = openIndicator(() => {
      this.indicator = undefined;
    });
    this.indicator.setStatus("Translating the page…");
    const blocks = collectBlocks(document.body);
    const sample = blocks
      .map((b) => b.text)
      .join("\n")
      .slice(0, SAMPLE_CHARS);
    const [settings, pageLanguage] = await Promise.all([getSettings(), detectLanguage(sample, document.body)]);
    if (this.phase === "stopped") return;
    this.to = settings.targetLanguage;
    this.family = settings.model;
    this.pageLanguage = pageLanguage;
    if (pageLanguage && sameLanguage(pageLanguage, this.to)) {
      this.end();
      this.indicator?.setStatus(`This page is already in ${languageLabel(this.to)}.`);
      return;
    }
    for (const block of blocks) this.add(block);
    this.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    void this.pump();
  }

  showOriginal(): void {
    this.end();
    if (session === this) session = undefined;
    for (const entry of this.entries) if (entry.state === "translated") restoreOriginal(entry.block);
    this.indicator?.close();
  }

  /**
   * Stops all work for good. What is translated stays until showOriginal(),
   * which picking Translate page again runs; with nothing translated, picking
   * it again starts afresh.
   */
  private end(): void {
    this.phase = "stopped";
    if (session === this && !this.entries.some((e) => e.state === "translated")) session = undefined;
    this.observer.disconnect();
    for (const request of this.requests) request.cancel();
    this.requests.clear();
    for (const pulse of this.pulses.values()) pulse.cancel();
    this.pulses.clear();
  }

  private add(block: Block): void {
    const pieces = piecesOf(block.text, this.pageLanguage);
    const entry: Entry = {
      block,
      pieces,
      states: pieces.map(() => "waiting"),
      translations: pieces.map(() => undefined),
      state: "pending",
    };
    this.entries.push(entry);
    for (const node of block.nodes) this.owner.set(node, entry);
  }

  /** How far a block is from the viewport, in pixels: 0 when on screen, Infinity when not shown at all. */
  private distance({ block }: Entry): number {
    if (!block.element.isConnected || !block.element.checkVisibility()) return Number.POSITIVE_INFINITY;
    const rect = block.element.getBoundingClientRect();
    if (rect.bottom < 0) return -rect.bottom;
    return Math.max(0, rect.top - innerHeight);
  }

  /** Sends requests until MAX_IN_FLIGHT are out or nothing waits, then brings the indicator up to date. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.phase !== "stopped" && this.requests.size < MAX_IN_FLIGHT && (await this.sendNext()));
    } finally {
      this.pumping = false;
    }
    this.update();
  }

  /**
   * Sends the next batch: waiting pieces of the blocks nearest the viewport,
   * all in one source language. Pieces already in the cache are filled in on
   * the way. False when nothing is left to send.
   */
  private async sendNext(): Promise<boolean> {
    const waiting = this.entries
      .filter((e) => e.state === "pending" && e.states.includes("waiting"))
      .map((entry) => ({ entry, distance: this.distance(entry) }))
      .sort((a, b) => a.distance - b.distance);
    const batch: { entry: Entry; index: number }[] = [];
    const texts: string[] = [];
    let from: string | undefined;
    let visible = false;
    collecting: for (const { entry, distance } of waiting) {
      if (!entry.block.element.isConnected) {
        entry.state = "skipped";
        continue;
      }
      // Detection runs on each block once, when it is first in line: skipping text already in
      // the target language needs a reliable answer, which short text often doesn't give.
      entry.from ??= (await detectReliably(entry.block.text)) ?? null;
      if (this.phase === "stopped") return false;
      if (entry.from && sameLanguage(entry.from, this.to)) {
        entry.state = "skipped";
        continue;
      }
      const lang = entry.from ?? this.pageLanguage;
      if (batch.length > 0 && lang !== from) continue;
      for (const [index, piece] of entry.pieces.entries()) {
        if (entry.states[index] !== "waiting") continue;
        const cached = cache.get(cacheKey(lang, this.to, piece));
        if (cached !== undefined) {
          entry.states[index] = "done";
          entry.translations[index] = cached;
          continue;
        }
        if (!fitsBatch(texts, piece)) break collecting;
        from = lang;
        visible ||= distance === 0;
        batch.push({ entry, index });
        texts.push(piece);
      }
      this.finishIfDone(entry);
    }
    if (batch.length === 0) return false;

    const blocks = new Set(batch.map((b) => b.entry));
    for (const { entry, index } of batch) entry.states[index] = "sent";
    for (const entry of blocks) this.pulse(entry.block.element);
    const request = translateBatch(texts, {
      family: this.family,
      priority: visible ? "user" : "background",
      from,
      to: this.to,
    });
    this.requests.add(request);
    request.result.then(
      (translations) => {
        this.requests.delete(request);
        if (this.phase === "stopped") return;
        translations.forEach((translation, i) => {
          const { entry, index } = batch[i] as { entry: Entry; index: number };
          entry.states[index] = "done";
          entry.translations[index] = translation;
          if (translation !== undefined) cache.set(cacheKey(from, this.to, texts[i] as string), translation);
        });
        for (const entry of blocks) this.finishIfDone(entry);
        void this.pump();
      },
      (error: unknown) => {
        this.requests.delete(request);
        if (this.phase !== "stopped") void this.fail(error);
      },
    );
    return true;
  }

  /** Puts a block's translation in once every piece is answered. */
  private finishIfDone(entry: Entry): void {
    if (entry.state !== "pending" || !entry.states.every((s) => s === "done")) return;
    this.unpulse(entry.block.element);
    if (entry.translations.every((t) => t === undefined)) {
      entry.state = "failed";
      return;
    }
    // A piece whose translation failed keeps its original text.
    setTranslation(
      entry.block,
      joinPieces(
        entry.translations.map((t, i) => t ?? (entry.pieces[i] as string)),
        this.to,
      ),
    );
    entry.state = "translated";
    for (const node of entry.block.nodes) this.written.set(node, node.data);
    if (entry.block.added) this.written.set(entry.block.added, entry.block.added.data);
    if (!this.reducedMotion) {
      entry.block.element.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 300, easing: "ease-out" });
    }
  }

  /** Blocks being translated pulse gently; with reduced motion they are dimmed instead. */
  private pulse(element: Element): void {
    if (this.pulses.has(element)) return;
    const keyframes = this.reducedMotion
      ? [{ opacity: 0.6 }, { opacity: 0.6 }]
      : [{ opacity: 1 }, { opacity: 0.5 }, { opacity: 1 }];
    this.pulses.set(element, element.animate(keyframes, { duration: 1600, iterations: Number.POSITIVE_INFINITY }));
  }

  private unpulse(element: Element): void {
    this.pulses.get(element)?.cancel();
    this.pulses.delete(element);
  }

  private async fail(error: unknown): Promise<void> {
    this.end();
    const reason = error instanceof TaskError ? error.reason : undefined;
    if (reason === "cancelled") return;
    this.indicator?.setProgress(0);
    this.indicator?.setAction(this.showOriginalAction());
    if (reason === "not-downloaded") {
      this.indicator?.setStatus("Nook needs to download its language model first. Opening settings…");
      await chrome.runtime.sendMessage({ type: "setup:open" } satisfies OpenSetupMessage);
    } else if (reason === "no-webgpu") {
      this.indicator?.setStatus("Translation needs WebGPU, which this browser or GPU doesn't offer.");
    } else {
      this.indicator?.setStatus(`Translation stopped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Show original, when anything is translated. */
  private showOriginalAction() {
    const any = this.entries.some((e) => e.state === "translated");
    return any ? { label: "Show original", run: () => this.showOriginal() } : undefined;
  }

  /**
   * Brings the indicator up to date: the bar on every call, the status and
   * button only when translating starts or ends, since the status is a live
   * region that screen readers announce.
   */
  private update(): void {
    if (this.phase === "stopped") return;
    const total = this.entries.length;
    const done = this.entries.filter((e) => e.state !== "pending").length;
    const phase = done < total ? "working" : "done";
    this.indicator?.setProgress(done, phase === "working" ? total : undefined);
    if (phase === this.phase) return;
    this.phase = phase;
    const fromLabel = this.pageLanguage ? ` from ${languageLabel(this.pageLanguage)}` : "";
    if (phase === "working") {
      this.indicator?.setStatus(`Translating${fromLabel}…`);
      this.indicator?.setAction({ label: "Cancel", run: () => this.cancel() });
    } else {
      this.indicator?.setStatus(`Translated${fromLabel}.${this.failedNote()}`);
      this.indicator?.setAction(this.showOriginalAction());
    }
  }

  /** Cancel: stops translating, and keeps what is translated so far. */
  private cancel(): void {
    this.end();
    this.indicator?.setProgress(0);
    this.indicator?.setStatus(`Stopped.${this.failedNote()}`);
    this.indicator?.setAction(this.showOriginalAction());
  }

  private failedNote(): string {
    const failed = this.entries.filter((e) => e.state === "failed").length;
    return failed > 0 ? ` ${failed} ${failed === 1 ? "part" : "parts"} couldn't be translated.` : "";
  }

  /** Picks up text the page adds or changes while it is translated. */
  private mutated(records: MutationRecord[]): void {
    const roots: Node[] = [];
    for (const record of records) {
      if (record.type === "characterData") {
        const node = record.target as Text;
        if (this.written.get(node) === node.data) continue;
        // The page rewrote the text: Nook lets go of the block, as there is no longer an original to put back.
        const entry = this.owner.get(node);
        if (entry) this.release(entry, node);
        this.written.delete(node);
        const count = (this.rewrites.get(node) ?? 0) + 1;
        this.rewrites.set(node, count);
        if (count <= MAX_REWRITES) roots.push(node);
      } else {
        for (const node of record.addedNodes) if (!this.written.has(node as Text)) roots.push(node);
      }
    }
    let found = false;
    for (const root of roots) {
      if (!root.isConnected) continue;
      for (const block of collectBlocks(root, (node) => !this.owner.has(node) && !this.written.has(node))) {
        this.add(block);
        found = true;
      }
    }
    if (found) void this.pump();
  }

  private release(entry: Entry, changed: Text): void {
    const { block } = entry;
    for (const node of block.nodes) this.owner.delete(node);
    this.unpulse(block.element);
    if (entry.state === "translated") {
      // Its other nodes hold Nook's text; they go back to the original, so nothing is left half translated.
      block.nodes.forEach((node, i) => {
        if (node === changed) return;
        node.data = block.originals[i] ?? "";
        this.written.set(node, node.data);
      });
      block.added?.remove();
      block.added = undefined;
    }
    entry.state = "skipped";
  }
}
