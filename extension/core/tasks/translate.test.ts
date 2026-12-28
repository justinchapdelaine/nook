import { expect, test } from "vitest";
import { TRANSLATOR } from "../models";
import { fitsContext, promptTokens } from "./budget";
import { cleanerFor, MAX_INPUT_CHARS, settleBlock, translatePrompt, translateRequest } from "./translate";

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
