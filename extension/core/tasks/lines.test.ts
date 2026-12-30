import { expect, test } from "vitest";
import { areItems, joinLines, middle, runsOn, spread } from "./lines";

test("a sentence's translation is laid out over its lines by their share of the text", () => {
  expect(
    spread("Complete guide for growing tomatoes at home", ["Guía completa para", "cultivar tomates", "en casa"]),
  ).toEqual(["Complete guide for", "growing tomatoes", "at home"]);
});

test("a text written without spaces is cut between words, not before punctuation", () => {
  const text = "図書館は月曜日に閉館となります。暖房を交換するためです。";
  const lines = spread(text, ["The library will be closed on Monday", "because the heating will be replaced."]);
  expect(lines.join("")).toBe(text);
  expect(lines).toHaveLength(2);
  expect(lines[1]).toMatch(/^[^。]/);
});

test("a tag stays whole and on its own line", () => {
  expect(
    spread("See <a1>the very long guide</a1> and <b2>this</b2> now", [
      "Voir <a1>le guide</a1> et",
      "<b2>ceci</b2> maintenant",
    ]),
  ).toEqual(["See <a1>the very long guide</a1>", "and <b2>this</b2> now"]);
  expect(
    spread("<a1>A</a1> <a2>whole lot of words</a2>", ["un", "deux", "<a1>a</a1>", "<a2>mots</a2>"]).slice(2),
  ).toEqual(["<a1>A</a1>", "<a2>whole lot of words</a2>"]);
});

test("a translation with fewer words than lines loses none", () => {
  expect(spread("Closed", ["ferme", "ture"])).toEqual(["Closed", ""]);
});

test("lines are cut near the middle, rather between sentences or items than inside one", () => {
  expect(middle(["Une phrase", "coupée ici.", "Une autre", "aussi."])).toBe(2);
  expect(middle(["Titre long", "- un", "deux", "trois"])).toBe(1);
  expect(middle(["un", "deux"])).toBe(1);
});

test("bullets make a list, other signs that open a line don't", () => {
  expect(areItems(["Contenu", "- un bol"])).toBe(true);
  expect(areItems(["内容物", "・本体", "∟PNG"])).toBe(true);
  expect(areItems(["Le forfait coûte environ", "$500 par mois"])).toBe(false);
});

test("numbered rows make a list, a single line that opens with a date or a number doesn't", () => {
  expect(areItems(["1. Ouvrir le fichier", "2. Choisir un nom"])).toBe(true);
  expect(areItems(["手順", "①開く", "②保存する"])).toBe(true);
  expect(areItems(["Die Bibliothek bleibt bis zum", "3. Mai geschlossen."])).toBe(false);
  expect(areItems(["Le sac pèse", "2.5 kg et la boîte", "3.5 kg"])).toBe(false);
});

test("lines of about one width with a sentence ending inside one are wrapped text, separate short ones aren't", () => {
  expect(runsOn(["La réunion prévue", "mardi est reportée. Le", "repas est annulé."])).toBe(true);
  expect(runsOn(["商品内容", "衣装データ", "購入ありがとうございます。返品はできません。", "対応アバター"])).toBe(
    false,
  );
  expect(runsOn(["Pommes", "Poires"])).toBe(false);
});

test("wrapped text whose sentences end with a space before the mark, or with a year, is running text", () => {
  expect(runsOn(["Vous venez demain ? Le", "repas sera servi à midi"])).toBe(true);
  expect(runsOn(["Le musée a fermé en 2024. Il", "ouvrira de nouveau bientôt"])).toBe(true);
  expect(runsOn(["Die Bibliothek bleibt am 3. Mai", "geschlossen"])).toBe(false);
});

test("lines are joined with a space, but not where Chinese or Japanese goes on", () => {
  expect(joinLines(["The meeting is off.", "The meal too."])).toBe("The meeting is off. The meal too.");
  expect(joinLines(["会議は延期です。", "<b1>食事</b1>も中止です。"])).toBe(
    "会議は延期です。<b1>食事</b1>も中止です。",
  );
  expect(joinLines(["新しい", "iPhone"])).toBe("新しい iPhone");
  expect(joinLines(["วันนี้ฝนตก", "เราอยู่บ้าน"])).toBe("วันนี้ฝนตก เราอยู่บ้าน");
});
