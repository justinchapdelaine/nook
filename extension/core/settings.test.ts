import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isExcluded, parseSites, SETTINGS_KEY, updateSettings } from "./settings";

describe("parseSites", () => {
  it("takes one site per line, from a bare name or a pasted address, without repeats", () => {
    const typed = " Example.com \n\nhttps://news.example.org/story?id=1\nexample.com/about\n*.wiki.test\nEXAMPLE.COM";
    expect(parseSites(typed)).toEqual(["example.com", "news.example.org", "*.wiki.test"]);
  });
});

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
