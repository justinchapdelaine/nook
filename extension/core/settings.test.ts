import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSettings, isExcluded, parseSites, updateSettings } from "./settings";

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

describe("settings storage", () => {
  let stored: Record<string, unknown> = {};
  beforeEach(() => {
    stored = {};
    const later = () => new Promise((resolve) => setTimeout(resolve, 1));
    vi.stubGlobal("chrome", {
      i18n: { getUILanguage: () => "en-GB" },
      storage: {
        local: {
          get: async (keys: string[]) => {
            await later();
            return structuredClone(
              Object.fromEntries(keys.filter((key) => key in stored).map((key) => [key, stored[key]])),
            );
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
    await Promise.all([updateSettings({ targetLanguage: "fr" }), updateSettings({ excludedSites: ["example.com"] })]);
    expect(await getSettings()).toMatchObject({ targetLanguage: "fr", excludedSites: ["example.com"] });
  });

  it("starts in the browser's language, or in English when Nook doesn't offer it", async () => {
    for (const [browser, language] of [
      ["fr-CA", "fr"],
      ["sv", "en"],
    ]) {
      chrome.i18n.getUILanguage = () => browser as string;
      expect((await getSettings()).targetLanguage).toBe(language);
    }
  });

  it("reads settings saved together under the old key, with newer ones taking over", async () => {
    stored.settings = { targetLanguage: "de", idleMinutes: 30 };
    expect(await getSettings()).toMatchObject({ targetLanguage: "de", idleMinutes: 30, model: "Qwen3.5-2B" });
    await updateSettings({ targetLanguage: "fr" });
    expect(await getSettings()).toMatchObject({ targetLanguage: "fr", idleMinutes: 30 });
  });
});
