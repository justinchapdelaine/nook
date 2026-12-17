import { describe, expect, it } from "vitest";
import { summarize } from "./frames";

// Frames every 10 ms from 0 to 100, a 300 ms stall, then every 10 ms again.
const frames = [...Array.from({ length: 11 }, (_, i) => i * 10), ...Array.from({ length: 11 }, (_, i) => 400 + i * 10)];

describe("summarize", () => {
  it("finds no stall in smooth frames", () => {
    expect(summarize(frames, [], 0, 100)).toMatchObject({ frames: 11, longestGapMs: 10, stalledMs: 0, gapsOver100: 0 });
  });

  it("counts only the part of a stall inside the window, but reports the whole gap", () => {
    expect(summarize(frames, [], 50, 250)).toMatchObject({
      ms: 200,
      longestGapMs: 300,
      stalledMs: 150,
      gapsOver100: 1,
      gapsOver250: 1,
    });
  });

  it("sees a stall that covers the whole window, with no frame inside it", () => {
    expect(summarize(frames, [], 150, 250)).toMatchObject({ frames: 0, longestGapMs: 300, stalledMs: 100 });
  });

  it("counts the page's own long frames that overlap the window", () => {
    const long = [
      { start: 120, duration: 80 },
      { start: 500, duration: 60 },
    ];
    expect(summarize(frames, long, 150, 300)).toMatchObject({ pageLongFrames: 1, pageLongFramesMs: 50 });
  });

  it("counts a gap still open at the end of the window", () => {
    const frames = [0, 10, 20];
    expect(summarize(frames, [], 0, 220)).toMatchObject({ longestGapMs: 200, stalledMs: 200, gapsOver100: 1 });
  });
});
