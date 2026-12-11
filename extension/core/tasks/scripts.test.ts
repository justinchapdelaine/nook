import { expect, test } from "vitest";
import { inWrongScript } from "./scripts";

test("a reply in the target language's script passes", () => {
  expect(inWrongScript("The cat is asleep.", "Le chat dort.", "en")).toBe(false);
  expect(inWrongScript("猫在睡觉。", "Le chat dort.", "zh")).toBe(false);
  expect(inWrongScript("猫が寝ている。", "Le chat dort.", "ja")).toBe(false);
  expect(inWrongScript("Кот спит, сказал Apple.", "Le chat dort, dit Apple.", "ru")).toBe(false);
});

test("a reply drifting into another script is caught", () => {
  expect(inWrongScript("The cat 正在睡觉.", "Le chat dort.", "en")).toBe(true);
  expect(inWrongScript("Кот спит.", "Le chat dort.", "en")).toBe(true);
  expect(inWrongScript("猫在睡觉。", "Le chat dort.", "ru")).toBe(true);
});

test("scripts already in the source, and Latin, are always allowed", () => {
  expect(inWrongScript("The film 千と千尋 won.", "Le film 千と千尋 a gagné.", "en")).toBe(false);
  expect(inWrongScript("猫在 iPhone 上睡觉。", "Le chat dort sur l'iPhone.", "zh")).toBe(false);
});

test("a target whose script isn't known is never flagged", () => {
  expect(inWrongScript("猫", "chat", "am")).toBe(false);
  expect(inWrongScript("猫", "chat", "not a tag!")).toBe(false);
});

test("Chinese where Japanese or Korean was asked for is caught, but a short name in Chinese characters isn't", () => {
  expect(
    inWrongScript(
      "猫在沙发上睡觉，从早上一直睡到现在，没有人想把它叫醒。",
      "Le chat dort sur le canapé depuis ce matin.",
      "ja",
    ),
  ).toBe(true);
  expect(
    inWrongScript(
      "猫在沙发上睡觉，从早上一直睡到现在，没有人想把它叫醒。",
      "Le chat dort sur le canapé depuis ce matin.",
      "ko",
    ),
  ).toBe(true);
  expect(
    inWrongScript("猫は今朝からずっとソファで寝ています。", "Le chat dort sur le canapé depuis ce matin.", "ja"),
  ).toBe(false);
  expect(inWrongScript("東京都", "Tokyo", "ja")).toBe(false);
  expect(inWrongScript("国際連合安全保障理事会", "United Nations Security Council", "ja")).toBe(false);
});

test("a Japanese list of names in kanji alone isn't taken for Chinese", () => {
  const cities = "東京、京都、大阪、名古屋、札幌、福岡、神戸、仙台、広島、横浜";
  expect(
    inWrongScript(cities, "Tokyo, Kyoto, Osaka, Nagoya, Sapporo, Fukuoka, Kobe, Sendai, Hiroshima, Yokohama", "ja"),
  ).toBe(false);
  // Chinese prose is still caught, whatever its punctuation.
  expect(inWrongScript("猫从今天早上开始一直在沙发上睡觉,没有人想把它叫醒.", "The cat sleeps.", "ja")).toBe(true);
});
