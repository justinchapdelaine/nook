import { describe, expect, it } from "vitest";
import { chooseLanguage, sameLanguage, translated } from "./language";

const reliable = (language: string) => ({ isReliable: true, languages: [{ language, percentage: 99 }] });

describe("chooseLanguage", () => {
  it("trusts reliable detection over the lang attribute", () => {
    expect(chooseLanguage(reliable("fr"), "en")).toBe("fr");
  });

  it("reduces detected tags to their primary subtag", () => {
    expect(chooseLanguage(reliable("zh-Hant"), undefined)).toBe("zh");
  });

  it("falls back to the lang attribute when detection is unsure", () => {
    expect(chooseLanguage({ isReliable: false, languages: [{ language: "de", percentage: 40 }] }, "en-GB")).toBe("en");
    expect(chooseLanguage(reliable("und"), "es")).toBe("es");
    expect(chooseLanguage(undefined, "ja")).toBe("ja");
  });

  it("ignores a lang attribute that isn't a language tag", () => {
    expect(chooseLanguage(undefined, "{{ locale }}")).toBeUndefined();
    expect(chooseLanguage(undefined, "en US")).toBeUndefined();
  });

  it("is unknown with neither", () => {
    expect(chooseLanguage({ isReliable: false, languages: [] }, " ")).toBeUndefined();
  });
});

describe("sameLanguage", () => {
  it("treats tl and fil as the same", () => {
    expect(sameLanguage("tl", "fil")).toBe(true);
    expect(sameLanguage("fr", "en")).toBe(false);
  });
});

describe("translated", () => {
  const detected = (lang: string | undefined) => async () => lang;

  it("passes a reply whose words mostly differ from the source's", async () => {
    expect(await translated("Le chat dort", "The cat sleeps", "en", "fr", detected("en"))).toBe(true);
  });

  it("turns down a reply handed back in the source language", async () => {
    expect(await translated("The cat sleeps today", "The cat sleeps", "en", "fr", detected("en"))).toBe(false);
  });

  it("passes references, whose titles and names stay as they are", async () => {
    const source =
      "Michael Guichard, « Histoire et philologie de la Mésopotamie », Annuaire de l'École pratique des hautes études, Section des sciences historiques et philologiques, vol. 147, 2016, p. 17-23 (lire en ligne)";
    const reply =
      "Michael Guichard, « History and Philology of Mesopotamia », Annuaire de l'École pratique des hautes études, Section des sciences historiques et philologiques, vol. 147, 2016, p. 17-23 (read online)";
    expect(await translated(reply, source, "fr", "en", detected("fr"))).toBe(true);
    const unchanged = "Wolfram von Soden, Akkadisches Handwörterbuch, vol. 1 : A-L, Wiesbaden, 1965, p. 481";
    expect(await translated(unchanged, unchanged, "de", "en", detected("de"))).toBe(true);
  });

  it("doesn't take a sentence with a number, a headline in capitals or a script without them for a reference", async () => {
    for (const text of [
      "Der Hund von Anna schläft seit 3 Tagen auf dem Sofa und will auch heute nicht nach draußen gehen",
      "Scientists Discover New Species in the Pacific Ocean",
      "LE CHAT EST VENDU À PART DEPUIS 2016",
      "展覧会は2024年12月25日に東京で開催されました。",
      "बैठक 15 मार्च 2024 को दिल्ली में हुई थी",
    ]) {
      expect(await translated(text, text, "de", "fr", detected("de"))).toBe(false);
    }
  });

  it("passes names, which aren't reliably in any language", async () => {
    expect(await translated("Marie Curie", "Marie Curie", "en", "fr", detected(undefined))).toBe(true);
  });
});
