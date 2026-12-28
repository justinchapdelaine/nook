import { expect, test } from "vitest";
import { TAG_RULE } from "../../extension/core/tasks/translate";
import { batchRequest } from "./batch-prompt";
import type { Send } from "./formatting-quality";
import { oneTextEach } from "./own-prompts";

test("a batch goes one text at a time in the model's own prompt and comes back as Nook's JSON", async () => {
  const sent: Parameters<Send>[0][] = [];
  const send: Send = async (request) => {
    sent.push(request);
    return { text: ` reply ${sent.length}`, totalMs: 10, finishReason: sent.length === 2 ? "length" : "stop" };
  };
  const reply = await oneTextEach(send, "en", "fr")(batchRequest(["The <b1>red</b1> cat", "A dog"], "en", "fr"));
  expect(JSON.parse(reply.text)).toEqual({ translations: { "1": "reply 1", "2": "reply 2" } });
  expect(reply).toMatchObject({ totalMs: 20, finishReason: "length" });
  expect(sent.map((r) => [r.messages.length, r.messages[0]?.role, r.jsonSchema])).toEqual([
    [1, "user", undefined],
    [1, "user", undefined],
  ]);
  expect(sent[0]?.messages[0]?.content).toMatch(/English text into French\.[\s\S]*\n\nThe <b id=1>red<\/b> cat$/);
  expect(sent[0]?.messages[0]?.content.startsWith(TAG_RULE)).toBe(true);
  expect(sent[1]?.messages[0]?.content).not.toContain(TAG_RULE);
});
