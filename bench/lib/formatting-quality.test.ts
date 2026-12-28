import { expect, test } from "vitest";
import { fromWire } from "../../extension/core/tasks/tags";
import { translateRequest } from "../../extension/core/tasks/translate";
import type { FormattingItem, Send } from "./formatting-quality";
import { scoreFormatting, TAG_RULES } from "./formatting-quality";

const items: FormattingItem[] = [
  { source: "The <b1>red</b1> cat", plain: "The red cat", reference: "Le chat rouge" },
  { source: "See <a1>Nook</a1> now", plain: "See Nook now", reference: "Voir Nook maintenant" },
  { source: "A <b1>big</b1> dog", plain: "A big dog", reference: "Un grand chien" },
  {
    source: "Read <a1>the guide</a1> (<b2>in French</b2>)",
    plain: "Read the guide (in French)",
    reference: "Lisez le guide (en français)",
  },
];

/**
 * A fake model: keeps the first text's tags, drops the second's (its word
 * stays the same), drops the third's tags but not its words, and drops the
 * fourth's second tag with its words. With the previous rule it also
 * leaves the first text's tagged word in English.
 */
const send: Send = async ({ messages }) => {
  const previous = messages[0]?.content.includes(TAG_RULES.previous);
  const replies: Record<string, string> = {
    "The <b1>red</b1> cat": previous ? "Le chat <b1>red</b1>" : "Le chat <b1>rouge</b1>",
    "See <a1>Nook</a1> now": "Voir Nook maintenant",
    "A <b1>big</b1> dog": "Un grand chien",
    "Read <a1>the guide</a1> (<b2>in French</b2>)": "Lisez <a1>le guide</a1>",
    "The red cat": "Le chat rouge",
    "See Nook now": "Voir Nook maintenant",
    "A big dog": "Un grand chien",
    "Read the guide (in French)": "Lisez le guide (en français)",
    // Tag words translated on their own, to put lost tags back.
    big: "grand",
    "the guide": "le guide",
    "in French": "en français",
  };
  // Read as Nook's own tags, whichever way they were sent; its replies are in Nook's, which Nook reads too.
  const user = fromWire(messages.at(-1)?.content ?? "");
  if (!user.startsWith("{")) return { text: replies[user] ?? user, totalMs: 10 };
  const texts = Object.values(JSON.parse(user) as Record<string, string>);
  const translations = Object.fromEntries(texts.map((t, i) => [String(i + 1), replies[t] ?? t]));
  return { text: JSON.stringify({ translations }), totalMs: 40 };
};

test("E9 scores each tag rule on batch requests", async () => {
  const scored = await scoreFormatting(items, "en", "fr", send, () => {});
  expect(scored.count).toBe(4);
  expect(scored.plain.chrf).toBe(100);
  expect(scored.variants.shipped).toMatchObject({
    kept: 1,
    repaired: 1,
    lost: 2,
    problems: { "missing tag": 2 },
    retried: 1,
    untranslatedTags: 0,
    batchesRedone: 0,
  });
  // The third and fourth texts went in without tags; their tags' words, translated alone, put them back.
  expect(scored.variants.shipped?.restore).toMatchObject({ sentencesLost: 2, sentences: 2, tagsLost: 3, tagsBack: 3 });
  expect(scored.variants.shipped?.restore.samples[0]?.restored).toBe("Un <b1>grand</b1> chien");
  expect(scored.variants.shipped?.repairs[0]?.repaired).toBe("Voir <a1>Nook</a1> maintenant");
  // The fourth text, sent again without tags, gets its words back.
  expect(scored.variants.shipped?.chrf.placed).toBe(100);
  expect(scored.variants.shipped?.chrf.tagged).toBeLessThan(100);
  expect(scored.variants.previous).toMatchObject({ untranslatedTags: 1, untranslated: ["red"] });
});

test("Nook's translation model gets Nook's own requests, one text at a time, and only the shipped tags", async () => {
  const sent: Parameters<Send>[0][] = [];
  const own: Send = async (request) => {
    sent.push(request);
    return { text: "Le chat", totalMs: 10 };
  };
  const scored = await scoreFormatting(items.slice(0, 2), "en", "fr", own, () => {}, undefined, undefined, true);
  expect(Object.keys(scored.variants)).toEqual(["shipped"]);
  expect(sent[0]).toEqual(translateRequest("The red cat", "en", "fr"));
  expect(sent).toContainEqual(translateRequest("The <b1>red</b1> cat", "en", "fr"));
  expect(sent.every(({ messages, jsonSchema }) => messages.length === 1 && !jsonSchema)).toBe(true);
});

test("E9 sends the formats' tags and reads the replies back into Nook's", async () => {
  const sent: string[] = [];
  // Answers in whatever format it was sent: keeps every tag, and translates "cat".
  const echo: Send = async ({ messages, jsonSchema }) => {
    const user = messages.at(-1)?.content ?? "";
    sent.push(user);
    if (!jsonSchema) return { text: user.replace("cat", "chat"), totalMs: 10 };
    const texts = Object.values(JSON.parse(user) as Record<string, string>);
    const translations = Object.fromEntries(texts.map((t, i) => [String(i + 1), t.replace("cat", "chat")]));
    return { text: JSON.stringify({ translations }), totalMs: 40 };
  };
  const scored = await scoreFormatting(items, "en", "fr", echo, () => {}, undefined, [
    "shipped",
    "numbered",
    "brackets",
  ]);
  expect(Object.keys(scored.variants)).toEqual(["shipped", "numbered", "brackets"]);
  expect(scored.variants.shipped).toMatchObject({ kept: 4, lost: 0 });
  expect(scored.variants.numbered).toMatchObject({ kept: 4, lost: 0 });
  expect(scored.variants.brackets).toMatchObject({ kept: 4, lost: 0 });
  // Every request, the batches included: two texts with the same tag numbers once kept Nook's own tags.
  const [shipped, numbered, brackets] = ["<a id=1>", "<a1>", "[1]"].map((t) => sent.filter((s) => s.includes(t)));
  for (const [requests, others] of [
    [shipped, /<[ab]1>|\[1\]/],
    [numbered, /<[ab] id=|\[1\]/],
    [brackets, /<[ab]/],
  ] as const) {
    expect(requests?.some((r) => r.startsWith("{"))).toBe(true);
    for (const r of requests ?? []) expect(r).not.toMatch(others);
  }
  expect(sent.join("\n")).toContain("<a id=1>the guide</a> (<b id=2>in French</b>)");
  expect(sent.join("\n")).toContain("<a1>the guide</a1> (<b2>in French</b2>)");
  expect(sent.join("\n")).toContain("[1]the guide[/1] ([2]in French[/2])");
});
