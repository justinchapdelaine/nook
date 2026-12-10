import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isExcluded, SETTINGS_KEY, updateSettings } from "./settings";

describe("isExcluded", () => {
  it("covers a site and its subdomains, however the subdomains are written", () => {
    for (const site of ["example.com", "*.example.com", ".example.com", " Example.COM "]) {
      expect(isExcluded("example.com", [site])).toBe(true);
      expect(isExcluded("www.example.com", [site])).toBe(true);
      expect(isExcluded("notexample.com", [site])).toBe(false);
    }
    expect(isExcluded("example.com", ["", "*."])).toBe(false);
  });
});

describe("updateSettings", () => {
  let stored: Record<string, unknown> = {};
  beforeEach(() => {
    stored = {};
    const later = () => new Promise((resolve) => setTimeout(resolve, 1));
    vi.stubGlobal("chrome", {
      i18n: { getUILanguage: () => "en-GB" },
      storage: {
        local: {
          get: async (key: string) => {
            await later();
            return { [key]: structuredClone(stored[key]) };
          },
          set: async (items: Record<string, unknown>) => {
            await later();
            Object.assign(stored, structuredClone(items));
          },
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps both of two changes made at once", async () => {
    await Promise.all([updateSettings({ targetLanguage: "fr" }), updateSettings({ idleMinutes: 30 })]);
    expect(stored[SETTINGS_KEY]).toMatchObject({ targetLanguage: "fr", idleMinutes: 30 });
  });
});
