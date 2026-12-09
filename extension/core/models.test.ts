import { describe, expect, it } from "vitest";
import { FAMILIES, lighterFamily } from "./models";

describe("lighterFamily", () => {
  it("suggests a model that needs less GPU memory, and none for the lightest", () => {
    const need = (id: string) =>
      Math.max(...(FAMILIES.find((f) => f.id === id)?.builds.map((b) => b.vramMB) ?? [Number.NaN]));
    const byNeed = [...FAMILIES].sort((a, b) => need(a.id) - need(b.id));
    const lightest = byNeed[0];
    const heaviest = byNeed.at(-1);
    if (!lightest || !heaviest) throw new Error("no models");
    expect(lighterFamily(lightest.id)).toBeUndefined();
    if (FAMILIES.length > 1) {
      const lighter = lighterFamily(heaviest.id);
      expect(lighter).toBeDefined();
      expect(need(lighter?.id ?? "")).toBeLessThan(need(heaviest.id));
    }
    expect(lighterFamily("no such model")).toBeUndefined();
  });
});
