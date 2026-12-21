import { expect, test } from "vitest";
import { fitsContext, promptTokens } from "./budget";
import type { BatchSender } from "./translate";
import {
  batchPrompt,
  batchRequest,
  batchSchema,
  batchTranslations,
  cleanerFor,
  fitsBatch,
  MAX_BATCH_CHARS,
  MAX_INPUT_CHARS,
  misaligned,
  parseBatch,
  translatePrompt,
  translateRequest,
} from "./translate";

test("the longest text one request takes fits the context window with its reply, a token a character", () => {
  const { messages, maxTokens } = translateRequest("字".repeat(MAX_INPUT_CHARS), "zh", "en");
  expect(fitsContext(promptTokens(messages), maxTokens)).toBe(true);
  const batch = batchRequest(["字".repeat(MAX_BATCH_CHARS)], "zh", "en");
  expect(fitsContext(promptTokens(batch.messages), batch.maxTokens)).toBe(true);
});

test("the batch prompt sends the texts numbered and names the count", () => {
  const [system, user] = batchPrompt(["Un", "Deux"], "fr", "en");
  expect(system?.content).toContain("from French to English");
  expect(system?.content).toContain("numbered 1 to 2");
  expect(user?.content).toBe('{"1":"Un","2":"Deux"}');
  expect(batchPrompt(["Un"], undefined, "en")[0]?.content).toMatch(/^Translate to English\./);
});

test("the batch schema holds the reply to one string under each text's number", () => {
  expect(JSON.parse(batchSchema(3)).properties.translations).toEqual({
    type: "object",
    properties: { "1": { type: "string" }, "2": { type: "string" }, "3": { type: "string" } },
    required: ["1", "2", "3"],
    additionalProperties: false,
  });
});

test("parseBatch takes a reply with one translation per text, tidied", () => {
  expect(parseBatch('{"translations":{"1":" One ","2":"**Two**"}}', ["Un", "Deux"], "en")).toEqual(["One", "Two"]);
  // Asterisks the source had stay.
  expect(parseBatch('{"translations":{"1":"*Note*"}}', ["*Note*"], "en")).toEqual(["*Note*"]);
});

test("parseBatch turns down a reply that isn't JSON, misses a number or leaves a text empty", () => {
  expect(parseBatch('{"translations":{"1":"One"', ["Un"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":{"1":"One"}}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":{"1":"One","2":""}}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":{"1":"One","2":3}}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch("null", ["Un"], "en")).toBeUndefined();
});

test("fitsBatch takes up to 4 texts and a character budget, but always a first text", () => {
  expect(fitsBatch([], "x".repeat(MAX_BATCH_CHARS * 2))).toBe(true);
  expect(fitsBatch(["a", "b", "c"], "d")).toBe(true);
  expect(fitsBatch(["a", "b", "c", "d"], "e")).toBe(false);
  expect(fitsBatch(["x".repeat(MAX_BATCH_CHARS - 5)], "123456")).toBe(false);
});

test("parseBatch turns down a translation that drifted into another language's script", () => {
  expect(parseBatch('{"translations":{"1":"One","2":"猫在睡觉"}}', ["Un", "Deux"], "en")).toBeUndefined();
  expect(parseBatch('{"translations":{"1":"猫在睡觉"}}', ["Le chat dort"], "zh")).toEqual(["猫在睡觉"]);
});

test("misaligned catches a text spread over the next one's place, or handed back as it was", () => {
  const necrology =
    "Nécrologie : 29 novembre : Luigi Camedda · 28 novembre : DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love";
  const footer = "Éphéméride détaillée du 30 novembre";
  // What a small model did on Wikipedia: the first text cut short, the rest of it put in the footer's place.
  expect(
    misaligned(
      [
        "Obituary: November 29th",
        "DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love",
      ],
      [necrology, footer],
    ),
  ).toBe(true);
  expect(
    misaligned(
      ["The cat sleeps", "début de la guerre d'Hiver entre la Finlande et l'Union soviétique."],
      ["Le chat dort", "début de la guerre d'Hiver entre la Finlande et l'Union soviétique."],
    ),
  ).toBe(true);
});

test("misaligned catches a text whose numbers all went missing, as when it got another text's translation", () => {
  // What 2B did on Wikipedia's front page: the end of the first line put in 1971's place, and 1971's own translation
  // dropped. The whole batch came back shorter, so each length looked in proportion.
  const texts = [
    "Mouvement social en France (mouvement lycéen et étudiant)",
    "1967 : en Afrique du Sud, le chirurgien Christiaan Barnard effectue la première transplantation cardiaque humaine.",
    "1971 : début de la troisième guerre indo-pakistanaise, conséquence de la guerre de libération du Bangladesh au Pakistan oriental.",
    "Révolution des Flamants roses",
  ];
  const translations = [
    "Social movement in France",
    "1967: in South Africa, the surgeon Christiaan Barnard performed the first human heart transplant.",
    "(youth and student movement)",
    "Rose Revolution",
  ];
  expect(misaligned(translations, texts)).toBe(true);
  translations[2] =
    "1971: start of the third Indo-Pakistani war, a result of the Bangladesh Liberation War in East Pakistan.";
  expect(misaligned(translations, texts)).toBe(false);
  // Numbers written with other separators, in full-width digits, or partly another way still count as kept.
  expect(misaligned(["more than 3,800 dead and 358,000 injured"], ["plus de 3 800 morts et 358 000 blessés"])).toBe(
    false,
  );
  expect(misaligned(["１９７１年、戦争が始まった。"], ["1971 : début de la guerre."])).toBe(false);
  expect(misaligned(["3800多人死亡，35.8万人受伤"], ["plus de 3 800 morts et 358 000 blessés"])).toBe(false);
  // Centuries and days may come back as Roman numerals or words; a year next to a count stays two numbers.
  expect(misaligned(["Au XXIe siècle, les villes ont grandi."], ["In the 21st century, cities grew."])).toBe(false);
  expect(misaligned(["En 1990, 300 personnes sont mortes."], ["In 1990 300 people died."])).toBe(false);
  expect(misaligned(["3,800 inhabitants"], ["3’800 Einwohner"])).toBe(false);
  // A number counts as kept only whole, not as part of a longer one.
  expect(misaligned(["Started in 1971."], ["197 morts."])).toBe(true);
  // A list of numbers stays a list, and digits of another script can't be compared.
  expect(misaligned(["In 1967 and 1971, wars."], ["En 1967, 1971 : guerres."])).toBe(false);
  expect(misaligned(["في عام ١٩٧١ بدأت الحرب."], ["1971 : début de la guerre."])).toBe(false);
  expect(misaligned(["The war began."], ["1971 : début de la guerre."])).toBe(true);
});

test("misaligned lets through translations of usual lengths, short names and languages that write shorter", () => {
  expect(
    misaligned(
      [
        "Obituary: November 29: Luigi Camedda · November 28: DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love",
        "Detailed ephemeris for November 30",
      ],
      [
        "Nécrologie : 29 novembre : Luigi Camedda · 28 novembre : DJ Chabin, Larbi Dahou, Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen, Mike Love",
        "Éphéméride détaillée du 30 novembre",
      ],
    ),
  ).toBe(false);
  expect(misaligned(["Edit", "DJ Chabin", "Archives"], ["Modifier", "DJ Chabin", "Archives"])).toBe(false);
  expect(misaligned(["猫在沙发上睡觉。", "编辑"], ["Le chat dort sur le canapé depuis ce matin.", "Modifier"])).toBe(
    false,
  );
});

test("misaligned doesn't take a list of names handed back as it was for a misplaced translation", () => {
  const names = "Jean-Jacques Descamps, Alfredo Escalera, Doug Gjertsen";
  expect(misaligned([names, "The cat sleeps"], [names, "Le chat dort"])).toBe(false);
});

test("the prompts explain tags only when a text has some", () => {
  expect(batchPrompt(["Un", "Deux"], "fr", "en")[0]?.content).not.toContain("tags");
  expect(batchPrompt(["Un <a1>lien</a1>", "Deux"], "fr", "en")[0]?.content).toContain(
    "Translate the words inside a tag",
  );
  expect(translatePrompt("Un <b1>mot</b1>", "fr", "en")[0]?.content).toContain("Translate the words inside a tag");
  expect(translatePrompt("Un mot", "fr", "en")[0]?.content).not.toContain("tags");
});

test("the prompts send tags as real HTML, and replies come back with Nook's", () => {
  expect(translatePrompt("Un <b1>mot</b1>", "fr", "en")[1]?.content).toBe("Un <b id=1>mot</b>");
  expect(JSON.parse(batchPrompt(["Un <a1>lien</a1>", "Deux"], "fr", "en")[1]?.content ?? "")).toEqual({
    1: "Un <a id=1>lien</a>",
    2: "Deux",
  });
  expect(cleanerFor("Un <b1>mot</b1>")("A <b id=1>word</b>")).toBe("A <b1>word</b1>");
  // Tags a reply adds to text without any are read too, so they are stripped like any others.
  expect(cleanerFor("Le chat dort")("<b id=1>The cat</b> sleeps")).toBe("<b1>The cat</b1> sleeps");
  // Page text that looks like tags, sent as it is, keeps what the reply wrote.
  expect(cleanerFor("Use <b id=1>")("Utilisez <b id=1>")).toBe("Utilisez <b id=1>");
  expect(parseBatch('{"translations":{"1":"A <a id=\\"1\\">link</a>"}}', ["Un <a1>lien</a1>"], "en")).toEqual([
    "A <a1>link</a1>",
  ]);
});

test("parseBatch hands translations back with their tags, judging only their words", () => {
  const texts = ["Lire <a1>le guide</a1>", "Le chat dort"];
  expect(parseBatch('{"translations":{"1":"Read <a1>the guide</a1>","2":"The cat sleeps"}}', texts, "en")).toEqual([
    "Read <a1>the guide</a1>",
    "The cat sleeps",
  ]);
  // Tags alone are not a translation.
  expect(parseBatch('{"translations":{"1":"<a1></a1>","2":"The cat sleeps"}}', texts, "en")).toBeUndefined();
});

/** A fake model with a fixed reply for each text, batched or alone; it records the texts sent alone. */
function fakeSender(replies: Record<string, string>) {
  const alone: string[] = [];
  const sender: BatchSender = {
    batch: async (texts) => ({
      text: JSON.stringify({
        translations: Object.fromEntries(texts.map((t, i) => [String(i + 1), replies[t] ?? ""])),
      }),
      cut: false,
    }),
    single: async (text) => {
      alone.push(text);
      return { text: replies[text] ?? "", cut: false };
    },
  };
  return { sender, alone };
}

test("batchTranslations sends a text again without tags when a dropped tag may have taken its words", async () => {
  const { sender, alone } = fakeSender({
    "Read <a1>the guide</a1> (<b2>in French</b2>)": "Lisez <a1>le guide</a1>",
    "Read the guide (in French)": "Lisez le guide (en français)",
    "The <b1>cat</b1> sleeps": "Le chat dort",
  });
  const result = await batchTranslations(
    ["Read <a1>the guide</a1> (<b2>in French</b2>)", "The <b1>cat</b1> sleeps"],
    "fr",
    sender,
  );
  expect(result.translations).toEqual(["Lisez le guide (en français)", "Le chat dort"]);
  expect(result.replies).toEqual(["Lisez <a1>le guide</a1>", "Le chat dort"]);
  expect(result).toMatchObject({ redone: false, retried: 1 });
  // Only the text that lost a tag with its words goes again; a reply that left out every tag keeps its words.
  expect(alone).toEqual(["Read the guide (in French)"]);
});

test("a text sent again without tags fails rather than miss words when that reply fails too", async () => {
  const { sender } = fakeSender({ "Read <a1>the guide</a1> (<b2>in French</b2>)": "Lisez <a1>le guide</a1>" });
  const result = await batchTranslations(["Read <a1>the guide</a1> (<b2>in French</b2>)"], "fr", sender);
  expect(result.translations).toEqual([undefined]);
});
