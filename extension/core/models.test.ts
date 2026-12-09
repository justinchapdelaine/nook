import { describe, expect, it } from "vitest";
import { FAMILIES, lighterFamily, vramOf } from "./models";

describe("lighterFamily", () => {
  it("suggests a model that needs less GPU memory, and none for the lightest", () => {
    const byNeed = [...FAMILIES].sort((a, b) => vramOf(a) - vramOf(b));
    const lightest = byNeed[0];
    const heaviest = byNeed.at(-1);
    if (!lightest || !heaviest) throw new Error("no models");
    expect(lighterFamily(lightest.id)).toBeUndefined();
    if (FAMILIES.length > 1) {
      const lighter = lighterFamily(heaviest.id);
      expect(lighter).toBeDefined();
      expect(vramOf(lighter ?? heaviest)).toBeLessThan(vramOf(heaviest));
    }
    expect(lighterFamily("no such model")).toBeUndefined();
  });
});
