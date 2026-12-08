import { expect, test } from "vitest";
import type { FormattingItem, Send } from "../../bench/lib/formatting-quality";
import { scoreFormatting } from "../../bench/lib/formatting-quality";

const items: FormattingItem[] = [
  { source: "The <b1>red</b1> cat", plain: "The red cat", runs: ["The ", "red", " cat"], reference: "Le chat rouge" },
  {
    source: "See <a1>Nook</a1> now",
    plain: "See Nook now",
    runs: ["See ", "Nook", " now"],
    reference: "Voir Nook maintenant",
  },
  { source: "A <b1>big</b1> dog", plain: "A big dog", runs: ["A ", "big", " dog"], reference: "Un grand chien" },
];

/** A fake model: keeps the first text's tags, drops the second's (its word stays the same), loses the third's. */
const send: Send = async ({ messages, jsonSchema }) => {
  const user = messages.at(-1)?.content ?? "";
  if (jsonSchema && user.startsWith("[")) return { text: '["Un ","grand"," chien"]', totalMs: 10 };
  const replies: Record<string, string> = {
    "The <b1>red</b1> cat": "Le chat <b1>rouge</b1>",
    "See <a1>Nook</a1> now": "Voir Nook maintenant",
    "A <b1>big</b1> dog": "Un grand chien",
    "The red cat": "Le chat rouge",
    "See Nook now": "Voir Nook maintenant",
    "A big dog": "Un grand chien",
  };
  const texts = Object.values(JSON.parse(user) as Record<string, string>);
  const translations = Object.fromEntries(texts.map((t, i) => [String(i + 1), replies[t] ?? t]));
  return { text: JSON.stringify({ translations }), totalMs: 40 };
};

test("E9 scores each fallback on the shipped batch requests", async () => {
  const scored = await scoreFormatting(
    items,
    "en",
    "fr",
    () => [{ role: "user", content: "[]" }],
    send,
    () => {},
  );
  expect(scored).toMatchObject({
    count: 3,
    kept: 1,
    repaired: 1,
    lost: 1,
    problems: { "missing tag": 1 },
    runsKept: 2,
    batchesRedone: { plain: 0, tagged: 0 },
  });
  expect(scored.repairs[0]?.repaired).toBe("Voir <a1>Nook</a1> maintenant");
  expect(scored.chrf.plain).toBe(100);
  expect(scored.chrf.tagged).toBe(100);
  expect(scored.msPerText.tagged).toBeCloseTo(40 / 3);
});
