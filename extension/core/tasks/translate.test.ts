import { expect, test } from "vitest";
import { TRANSLATOR } from "../models";
import { fitsContext, promptTokens } from "./budget";
import {
  cleanerFor,
  copiesPrompt,
  MAX_INPUT_CHARS,
  settleBlock,
  settleLines,
  TAG_RULE,
  translatePrompt,
  translateRequest,
} from "./translate";

test("the longest text one request takes fits the model's context window with its reply, a token a character", () => {
  for (const text of ["字".repeat(MAX_INPUT_CHARS), `<b1>字</b1>${"字".repeat(MAX_INPUT_CHARS - 10)}`]) {
    const { messages, maxTokens } = translateRequest(text, "zh", "en");
    expect(fitsContext(promptTokens(messages), maxTokens, TRANSLATOR.contextWindow)).toBe(true);
  }
});

test("the prompt is one user message in the model's own words, naming the source language when it's known", () => {
  const [message, ...others] = translatePrompt("Petite", "fr", "en");
  expect(others).toEqual([]);
  expect(message?.role).toBe("user");
  expect(message?.content).toMatch(/^Translate the following French text into English\. [^\n]*:\n\nPetite$/);
  expect(translatePrompt("Petite", undefined, "en")[0]?.content).toMatch(
    /^Translate the following text into English\./,
  );
});

test("the prompt explains tags only when the text has some, and sends them as real HTML", () => {
  const tagged = translatePrompt("Un <b1>mot</b1>", "fr", "en")[0]?.content;
  expect(tagged).toContain("Translate the words inside a tag");
  expect(tagged).toMatch(/\n\nUn <b id=1>mot<\/b>$/);
  expect(translatePrompt("Un mot", "fr", "en")[0]?.content).not.toContain("tags");
});

test("replies come back with Nook's own tags", () => {
  expect(cleanerFor("Un <b1>mot</b1>")("A <b id=1>word</b>")).toBe("A <b1>word</b1>");
  // Tags a reply adds to text without any are read too, so they are stripped like any others.
  expect(cleanerFor("Le chat dort")("<b id=1>The cat</b> sleeps")).toBe("<b1>The cat</b1> sleeps");
  // Page text that looks like tags, sent as it is, keeps what the reply wrote.
  expect(cleanerFor("Use <b id=1>")("Utilisez <b id=1>")).toBe("Utilisez <b id=1>");
});

/** A fake model with a fixed reply for each text, and none for any other; it records the texts sent. */
function fakeModel(replies: Record<string, string>) {
  const sent: string[] = [];
  const send = async (text: string) => {
    sent.push(text);
    return replies[text];
  };
  return { send, sent };
}

test("a translation keeps its tags, or goes in without them when the reply kept the words", async () => {
  const source = "The <b1>cat</b1> sleeps";
  const kept = fakeModel({ [source]: "Le <b1>chat</b1> dort" });
  expect(await settleBlock(source, kept.send)).toMatchObject({ translation: "Le <b1>chat</b1> dort" });
  const plain = fakeModel({ [source]: "Le chat dort" });
  expect(await settleBlock(source, plain.send)).toMatchObject({ translation: "Le chat dort", retried: false });
  expect(plain.sent).toHaveLength(1);
});

const GUIDE = "Read <a1>the guide</a1> (<b2>in French</b2>)";

test("a text goes again without tags when a dropped tag may have taken its words", async () => {
  const { send, sent } = fakeModel({
    [GUIDE]: "Lisez <a1>le guide</a1>",
    "Read the guide (in French)": "Lisez le guide (en français)",
  });
  expect(await settleBlock(GUIDE, send)).toEqual({
    translation: "Lisez le guide (en français)",
    reply: "Lisez <a1>le guide</a1>",
    retried: true,
  });
  expect(sent).toEqual([GUIDE, "Read the guide (in French)"]);
});

test("a text sent again without tags fails rather than miss words when that reply fails too", async () => {
  const { send } = fakeModel({ [GUIDE]: "Lisez <a1>le guide</a1>" });
  expect((await settleBlock(GUIDE, send)).translation).toBeUndefined();
});

/** Answers each text from a list, and keeps what was sent. */
const answering = (replies: Record<string, string>) => {
  const sent: string[] = [];
  return {
    sent,
    send: async (text: string) => {
      sent.push(text);
      return replies[text];
    },
  };
};

test("lines answered line for line keep their places, each with its own tags", async () => {
  const { sent, send } = answering({ "Un <a1>lien</a1>\nDeux": "One <a1>link</a1>\n\nTwo" });
  expect(await settleLines(["Un <a1>lien</a1>", "Deux"], send)).toEqual(["One <a1>link</a1>", "Two"]);
  expect(sent).toHaveLength(1);
});

test("a sentence over several lines, answered on one, is laid out over them again", async () => {
  const { sent, send } = answering({ "La réunion prévue\nmardi est reportée": "The meeting on Tuesday is postponed" });
  expect(await settleLines(["La réunion prévue", "mardi est reportée"], send)).toEqual([
    "The meeting on",
    "Tuesday is postponed",
  ]);
  expect(sent).toHaveLength(1);
});

test("lines the reply can't be matched with go again in halves", async () => {
  const { send } = answering({
    "- Un\n- Deux\n- Trois\n- Quatre": "- One\n- Two Three\n- Four",
    "- Un\n- Deux": "- One\n- Two",
    "- Quatre": "- Four",
  });
  const lines = ["- Un", "- Deux", "- Trois", "- Quatre"];
  expect(await settleLines(lines, send)).toEqual(["- One", "- Two", undefined, "- Four"]);
});

test("lines that fail together are halved only once", async () => {
  const { sent, send } = answering({});
  const lines = Array.from({ length: 16 }, (_, i) => `- Ligne ${i}`);
  expect(await settleLines(lines, send)).toEqual(lines.map(() => undefined));
  expect(sent).toHaveLength(3);
});

test("a reply that leaves lines without words, or runs a list together, isn't laid out over them", async () => {
  const { send } = answering({ "Pommes\nPoires": "Apples", Pommes: "Apples", Poires: "Pears" });
  expect(await settleLines(["Pommes", "Poires"], send)).toEqual(["Apples", "Pears"]);
  const list = answering({ "- Un\n- Deux": "- One and two", "- Un": "- One", "- Deux": "- Two" });
  expect(await settleLines(["- Un", "- Deux"], list.send)).toEqual(["- One", "- Two"]);
});

test("running text answered with a line for each sentence is laid out over its lines", async () => {
  const { sent, send } = answering({
    "La réunion prévue\nmardi est reportée. Le\nrepas est annulé.":
      "Tuesday's meeting is postponed.\nThe meal is cancelled.",
  });
  const lines = await settleLines(["La réunion prévue", "mardi est reportée. Le", "repas est annulé."], send);
  expect(lines.join(" ")).toBe("Tuesday's meeting is postponed. The meal is cancelled.");
  expect(sent).toHaveLength(1);
});

test("sentences laid out over lines get no space between them in Japanese", async () => {
  const lines = ["La réunion prévue", "mardi est reportée. Le", "repas est annulé."];
  const { send } = answering({ [lines.join("\n")]: "火曜日の会議は延期されました。\n食事は中止です。" });
  expect((await settleLines(lines, send)).join("")).toBe("火曜日の会議は延期されました。食事は中止です。");
});

test("neighbouring links keep their tags in a sentence over several lines", async () => {
  const { send } = answering({
    "Il est un\n<a1>physicien</a1> <a2>allemand</a2>": "He is a <a1>physicist</a1> <a2>German</a2>",
  });
  expect(await settleLines(["Il est un", "<a1>physicien</a1> <a2>allemand</a2>"], send)).toEqual([
    "He is a",
    "<a1>physicist</a1> <a2>German</a2>",
  ]);
});

test("lines whose joined reply fails are tried in halves", async () => {
  const { send } = answering({
    "Voir <a1>ici</a1> et\n<a2>là</a2> aussi": "See <a1>here</a1> and also",
    "Voir <a1>ici</a1> et": "See <a1>here</a1> and",
    "<a2>là</a2> aussi": "<a2>there</a2> too",
  });
  expect(await settleLines(["Voir <a1>ici</a1> et", "<a2>là</a2> aussi"], send)).toEqual([
    "See <a1>here</a1> and",
    "<a2>there</a2> too",
  ]);
});

/** The start of a reply Hy-MT3 gave on a French Wikipedia page, the rule's words run into the translation. */
const LEAKED =
  "Cuneiform tablets from <a1>Adab</a1> also contain the words inside tags like <a1>…</a1> or <b2>…</b2>. Translate the words inside a tag like every other word, and put the tag around their translation.";
const TABLETS = "Des tablettes cunéiformes d'<a1>Adab</a1>";

test("a reply that copies the prompt is spotted, whole, in part or translated", () => {
  expect(copiesPrompt(TABLETS, LEAKED)).toBe(true);
  const { messages } = translateRequest(TABLETS, "fr", "en");
  expect(copiesPrompt(TABLETS, cleanerFor(TABLETS)(messages[0]?.content ?? ""))).toBe(true);
  // Only the rule's example, whose own words don't count.
  const example = `Tablets from <a1>Adab</a1>. ${TAG_RULE.slice(TAG_RULE.indexOf("For example"))}`;
  expect(copiesPrompt(TABLETS, cleanerFor(TABLETS)(example))).toBe(true);
  expect(copiesPrompt(TABLETS, "Einige Texte enthalten HTML-Tags wie <a1>…</a1> oder <b2>…</b2>.")).toBe(true);
  // The same with the dots typed out.
  const typed = "Einige Texte enthalten HTML-Tags wie <a id=1>...</a> oder <b id=2>...</b>.";
  expect(copiesPrompt(TABLETS, cleanerFor(TABLETS)(typed))).toBe(true);
});

test("a translation isn't taken for a copy of the prompt", () => {
  expect(copiesPrompt(TABLETS, "Cuneiform tablets from <a1>Adab</a1>")).toBe(false);
  // The rule's example can be a real translation.
  expect(copiesPrompt("<a1>Нью-Йорк</a1> — <b2>большой город</b2>", "<a1>New York</a1> is a <b2>big city</b2>")).toBe(
    false,
  );
  // Without tags, the prompt has no tag rule to copy.
  expect(
    copiesPrompt("Copiez chaque balise.", "Copy each tag itself exactly, and don't add, remove or renumber tags."),
  ).toBe(false);
  // A page can have the prompt's words, or a link of dots, itself.
  expect(copiesPrompt(`<a1>1</a1> ${TAG_RULE}`, `<a1>1</a1> ${TAG_RULE}`)).toBe(false);
  expect(copiesPrompt("Pages 1 <a1>…</a1> 9", "Pages 1 <a1>…</a1> 9")).toBe(false);
  expect(copiesPrompt("Pages 1 <a1>...</a1> 9", "Pages 1 <a1>…</a1> 9")).toBe(false);
  expect(copiesPrompt("Pages 1 <a1>…</a1> 9", "Pages 1 <a1>...</a1> 9")).toBe(false);
});

test("a text whose reply copied the prompt goes again without tags", async () => {
  const plain = "Des tablettes cunéiformes d'Adab";
  const { send, sent } = fakeModel({ [TABLETS]: LEAKED, [plain]: "Cuneiform tablets from Adab" });
  expect(await settleBlock(TABLETS, send)).toEqual({
    translation: "Cuneiform tablets from Adab",
    reply: LEAKED,
    retried: true,
  });
  expect(sent).toEqual([TABLETS, plain]);
  expect(await settleLines([TABLETS], send)).toEqual(["Cuneiform tablets from Adab"]);
});

test("lines whose reply copied the prompt go again together without tags", async () => {
  const { sent, send } = answering({
    "Un <a1>lien</a1>\nDeux": "Copy each tag itself exactly, and don't add, remove or renumber tags.\nOne link",
    "Un lien\nDeux": "One link\nTwo",
  });
  expect(await settleLines(["Un <a1>lien</a1>", "Deux"], send)).toEqual(["One link", "Two"]);
  expect(sent).toHaveLength(2);
});

test("a copy of the prompt is no reply to a text without tags, nor to one sent again for a lost tag", async () => {
  const copy = "Note that you should only output the translated result without any additional explanation: Hello";
  const plain = answering({ Bonjour: copy });
  expect(await settleLines(["Bonjour"], plain.send)).toEqual([undefined]);
  expect(plain.sent).toHaveLength(1);
  // The page's own words that look like tags are never taken out to ask again.
  const markup = answering({ "Fermez avec </b1> puis lisez": LEAKED });
  expect(await settleLines(["Fermez avec </b1> puis lisez"], markup.send)).toEqual([undefined]);
  expect(markup.sent).toHaveLength(1);
  const twice = answering({ [TABLETS]: LEAKED, "Des tablettes cunéiformes d'Adab": copy });
  expect(await settleLines([TABLETS], twice.send)).toEqual([undefined]);
  const { send } = fakeModel({ [GUIDE]: "Lisez <a1>le guide</a1>", "Read the guide (in French)": copy });
  expect((await settleBlock(GUIDE, send)).translation).toBeUndefined();
});
