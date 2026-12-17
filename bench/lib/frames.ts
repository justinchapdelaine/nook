// Screen stalls on the benchmark page, for E10. A requestAnimationFrame loop
// records when each frame starts; a gap far longer than the display's frame
// time means the browser drew nothing in between. Long animation frames
// (frames the page's own scripts kept busy) are recorded beside them, so a
// stall the page caused itself can be told from one the GPU caused. All
// times are epoch ms (performance.timeOrigin + a page timestamp), the clock
// the hosts report load steps in.

/** A gap between two frames longer than this counts as a stall: about three frames at 60 Hz. */
export const STALL_MS = 50;

export type LongFrame = { start: number; duration: number };

export type WindowSummary = {
  ms: number;
  frames: number;
  /** The longest gap between frames that overlaps the window, whole. */
  longestGapMs: number;
  /** Time in the window that lies inside gaps longer than STALL_MS. */
  stalledMs: number;
  /** Gaps longer than 100 ms and 250 ms that overlap the window. */
  gapsOver100: number;
  gapsOver250: number;
  /** Long animation frames on the page itself that overlap the window, and their total length. */
  pageLongFrames: number;
  pageLongFramesMs: number;
};

const overlap = (a: number, b: number, from: number, to: number) => Math.max(0, Math.min(b, to) - Math.max(a, from));

/** Summarizes the frames (sorted frame start times) and long frames that fall in [from, to]. */
export function summarize(frames: readonly number[], longFrames: readonly LongFrame[], from: number, to: number) {
  const summary: WindowSummary = {
    ms: Math.round(to - from),
    frames: frames.filter((t) => t >= from && t <= to).length,
    longestGapMs: 0,
    stalledMs: 0,
    gapsOver100: 0,
    gapsOver250: 0,
    pageLongFrames: 0,
    pageLongFramesMs: 0,
  };
  const countGap = (a: number, b: number) => {
    const inside = overlap(a, b, from, to);
    if (inside <= 0) return;
    const gap = b - a;
    summary.longestGapMs = Math.max(summary.longestGapMs, Math.round(gap));
    if (gap > STALL_MS) summary.stalledMs += inside;
    if (gap > 100) summary.gapsOver100++;
    if (gap > 250) summary.gapsOver250++;
  };
  for (let i = 1; i < frames.length; i++) countGap(frames[i - 1] as number, frames[i] as number);
  // A gap still open at the end of the window (no frame since) counts up to `to`: the screen may still be stuck.
  const last = frames.at(-1);
  if (last !== undefined && last < to) countGap(last, to);
  summary.stalledMs = Math.round(summary.stalledMs);
  for (const frame of longFrames) {
    const inside = overlap(frame.start, frame.start + frame.duration, from, to);
    if (inside <= 0) continue;
    summary.pageLongFrames++;
    summary.pageLongFramesMs += Math.round(inside);
  }
  return summary;
}

/** Records frames and long animation frames until stopped. Keep the page in front while it runs. */
export function watchFrames() {
  const frames: number[] = [];
  const longFrames: LongFrame[] = [];
  let hidden = false;
  let handle = 0;
  const tick = (time: DOMHighResTimeStamp) => {
    frames.push(performance.timeOrigin + time);
    handle = requestAnimationFrame(tick);
  };
  handle = requestAnimationFrame(tick);
  // Ignored where long animation frames aren't supported: the stalls are still measured.
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      longFrames.push({ start: performance.timeOrigin + entry.startTime, duration: entry.duration });
  });
  if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame"))
    observer.observe({ type: "long-animation-frame" });
  // A hidden page draws no frames, which would read as one long stall.
  const onVisibility = () => {
    if (document.visibilityState === "hidden") hidden = true;
  };
  document.addEventListener("visibilitychange", onVisibility);
  return {
    summarize: (from: number, to: number) => summarize(frames, longFrames, from, to),
    /** Whether the page was hidden at any point, which spoils the measurement. */
    wasHidden: () => hidden,
    stop() {
      cancelAnimationFrame(handle);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

export type FrameWatch = ReturnType<typeof watchFrames>;
