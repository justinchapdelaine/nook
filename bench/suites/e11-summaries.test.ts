import { describe, expect, it } from "vitest";
import { firstStop } from "./e11-summaries";

describe("firstStop", () => {
  it("finds the stop Nook would hit first while streaming, not one found in the whole reply", () => {
    // Stops at "XX" once it appears, but only while the reply doesn't yet hold "end".
    const stopAt = (reply: string) => (reply.includes("end") ? -1 : reply.indexOf("XX"));
    const reply = `${"a".repeat(20)}XX${"b".repeat(20)}end`;
    expect(stopAt(reply)).toBe(-1);
    expect(firstStop(reply, stopAt)).toBe(20);
  });

  it("checks the whole reply at the end, and gives -1 with no check or no stop", () => {
    expect(firstStop("abcXY", (r) => r.indexOf("XY"))).toBe(3);
    expect(firstStop("abc", () => -1)).toBe(-1);
    expect(firstStop("abc")).toBe(-1);
  });
});
