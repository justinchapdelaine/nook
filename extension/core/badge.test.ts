import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flashBadge, showBadge } from "./badge";

describe("badge", () => {
  let text = "";
  beforeEach(() => {
    vi.useFakeTimers();
    const later = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    };
    vi.stubGlobal("chrome", {
      action: {
        setBadgeBackgroundColor: later,
        setBadgeTextColor: later,
        setBadgeText: async (details: { text: string }) => {
          await later();
          text = details.text;
        },
        setTitle: later,
      },
      runtime: { getManifest: () => ({ action: { default_title: "Nook" } }) },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a badge shown while an earlier flash was still being set", async () => {
    void flashBadge("0", "nothing to do", "info");
    void showBadge("…", "working…");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(text).toBe("…");
  });

  it("clears a flash after a few seconds", async () => {
    void flashBadge("3", "closed 3 tabs", "done");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(text).toBe("");
  });
});
