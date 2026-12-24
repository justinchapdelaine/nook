import { expect, test } from "vitest";
import type { GenerateRequest } from "../runtime/protocol";
import { estimateTokens, fitsContext, promptTokens } from "./budget";
import type { Sender } from "./checked";
import type { Reply, ReplyHandlers } from "./host";
import {
  cleanSummary,
  MAX_PARTS,
  NOTES_TOKENS,
  notesPrompt,
  partsOf,
  pastLastPoint,
  summarize,
  summaryPrompt,
} from "./summarize";

/** A sender that answers each request with `answer(request)`, streamed in one piece, and records the requests. */
function scripted(answer: (request: GenerateRequest) => string | Reply) {
  const requests: GenerateRequest[] = [];
  const send: Sender = (request: GenerateRequest, handlers: ReplyHandlers) => {
    requests.push(request);
    const reply = answer(request);
    const { text, finishReason } = typeof reply === "string" ? { text: reply, finishReason: "stop" as const } : reply;
    handlers.onReply?.(text);
    return { result: Promise.resolve({ text, finishReason }), cancel: () => {} };
  };
  return { send, requests };
}

const system = (request: GenerateRequest | undefined) => request?.messages[0]?.content ?? "";
const user = (request: GenerateRequest | undefined) => request?.messages[1]?.content ?? "";
/** The last line of a summary's request, after the text. */
const reminder = (language: string) =>
  `\n\nNow write the summary in ${language}: the gist first, then the bullet points.`;
const options = {
  kind: "page" as const,
  family: "Qwen3.5-2B",
  to: "en",
  title: "A page",
  detectIn: async () => undefined,
};

test("a text that fits is summarized in one request, with the title, streamed and cleaned", async () => {
  const { send, requests } = scripted(() => "**The gist.**\n- One\n* Two");
  const seen: string[] = [];
  const summary = await summarize("Some text.", { ...options, onText: (text) => seen.push(text) }, send).result;
  expect(summary).toEqual({ text: "The gist.\n• One\n• Two", cut: undefined });
  expect(requests).toHaveLength(1);
  expect(system(requests[0])).toMatch(/^Summarize the web page the user sends in English\./);
  expect(user(requests[0])).toBe(`Title: A page\n\nSome text.${reminder("English")}`);
  expect(requests[0]?.priority).toBe("user");
  expect(seen.at(-1)).toBe("The gist.\n• One\n• Two");
});

test("a selection and a page ask for the same gist and bullet points", () => {
  const [selection] = summaryPrompt("Text", { kind: "selection", to: "fr" });
  const [page] = summaryPrompt("Text", { kind: "page", to: "fr" });
  expect(selection?.content).toMatch(/^Summarize the text the user sends in French\. Start with one sentence/);
  expect(page?.content).toMatch(/^Summarize the web page the user sends in French\. Start with one sentence/);
  expect(selection?.content.replace("the text", "the web page")).toBe(page?.content);
});

test("a long text is read in parts, notes on each, then summarized from the notes", async () => {
  const paragraph = "word ".repeat(1000).trim();
  const text = Array.from({ length: 12 }, () => paragraph).join("\n\n");
  const { send, requests } = scripted((request) =>
    system(request).startsWith("The user sends part") ? "- a note" : "Summary.",
  );
  const parts: string[] = [];
  const summary = await summarize(text, { ...options, onPart: (i, n) => parts.push(`${i}/${n}`) }, send).result;
  expect(summary.text).toBe("Summary.");
  expect(summary.partial).toBeUndefined();
  const count = requests.length - 1;
  expect(count).toBeGreaterThan(1);
  expect(parts).toEqual(Array.from({ length: count }, (_, i) => `${i + 1}/${count}`));
  expect(system(requests[0])).toContain(`part 1 of ${count}`);
  // Whole paragraphs only: none is cut.
  for (const request of requests.slice(0, -1)) {
    const paragraphs = user(request).split("\n\n");
    expect(paragraphs.pop()).toBe("Now write the notes in English.");
    for (const p of paragraphs) expect(p).toBe(paragraph);
  }
  expect(system(requests.at(-1))).toContain("notes on a long web page");
  expect(user(requests.at(-1))).toBe(
    `Title: A page\n\n${Array(count).fill("• a note").join("\n\n")}${reminder("English")}`,
  );
});

test("past the most parts, only the start is summarized, and the summary says so", async () => {
  const text = Array.from({ length: 1000 }, () => "word ".repeat(200)).join("\n");
  const { send, requests } = scripted(() => "- note");
  const summary = await summarize(text, options, send).result;
  expect(requests.filter((r) => system(r).includes(`of ${MAX_PARTS} of a longer text`))).toHaveLength(MAX_PARTS);
  expect(summary.partial).toBe(true);
});

test("notes too long for one request are combined in groups until they fit", async () => {
  const paragraph = "word ".repeat(1000).trim();
  const text = Array.from({ length: 40 }, () => paragraph).join("\n\n");
  // Every note at its limit, by the estimate.
  const note = `- ${"a".repeat(NOTES_TOKENS * 2 - 4)}`;
  const { send, requests } = scripted((request) =>
    system(request).startsWith("The user sends part") ? note : "Summary.",
  );
  const combined: string[] = [];
  const summary = await summarize(text, { ...options, onCombine: (i, n) => combined.push(`${i}/${n}`) }, send).result;
  expect(summary).toMatchObject({ text: "Summary.", partial: undefined });
  expect(combined.length).toBeGreaterThan(1);
  expect(combined.at(-1)).toBe(`${combined.length}/${combined.length}`);
  for (const request of requests) expect(fitsContext(promptTokens(request.messages), request.maxTokens)).toBe(true);
});

test("a reply in the wrong writing system is asked for once more, a little warmer", async () => {
  let tries = 0;
  const { send, requests } = scripted(() => (tries++ === 0 ? "这是一个摘要" : "A summary."));
  const summary = await summarize("Some text.", options, send).result;
  expect(summary.text).toBe("A summary.");
  // Greedy first: sampling made small models invent facts.
  expect(requests.map((request) => request.temperature)).toEqual([0, 0.5]);
});

test("a summary or a note that loops is asked for once more", async () => {
  const looped = (text: string): Reply => ({ text, finishReason: "stopped" });
  /** The summary when the first try gives `first` and the second `second`. */
  const tried = (first: Reply, second: string | Reply) => {
    let tries = 0;
    return summarize("Some text.", options, scripted(() => (tries++ === 0 ? first : second)).send).result;
  };
  const first = looped("Gist.\n- One");
  expect(await tried(first, "Gist.\n- One\n- Two")).toEqual({ text: "Gist.\n• One\n• Two", cut: undefined });
  // When the second is no good either, the one that says more stays, but never one in the wrong language.
  const kept = { cut: "repetition", unsure: true };
  expect(await tried(first, looped("Gist.\n- One\n- Two"))).toEqual({ ...kept, text: "Gist.\n• One\n• Two" });
  expect(await tried(first, looped("Gist."))).toEqual({ ...kept, text: "Gist.\n• One" });
  expect(await tried(first, "这是一个很长很长的摘要")).toEqual({ ...kept, text: "Gist.\n• One" });
  // Notes that loop both times leave points out, so the summary says it may be wrong.
  const text = Array.from({ length: 12 }, () => "word ".repeat(1000).trim()).join("\n\n");
  const { send } = scripted((request) =>
    system(request).startsWith("The user sends part") ? { text: "- a note", finishReason: "stopped" } : "Summary.",
  );
  expect(await summarize(text, options, send).result).toMatchObject({ text: "Summary.", unsure: true });
});

test("a summary in the text's language, not the user's, is asked for once more", async () => {
  let tries = 0;
  const { send, requests } = scripted(() => (tries++ === 0 ? "Un résumé." : "A summary."));
  const detectIn = async (text: string) => (text.startsWith("Un") ? "fr" : "en");
  const summary = await summarize("Du texte.", { ...options, detectIn }, send).result;
  expect(summary).toEqual({ text: "A summary.", cut: undefined });
  expect(requests).toHaveLength(2);
});

test("a reply that fails twice stays, marked unsure", async () => {
  const { send } = scripted(() => "这是一个摘要");
  const summary = await summarize("Some text.", options, send).result;
  expect(summary).toMatchObject({ text: "这是一个摘要", unsure: true });
});

test("a reply at the token limit says so", async () => {
  const { send } = scripted(() => ({ text: "Cut", finishReason: "length" }));
  expect((await summarize("Some text.", options, send).result).cut).toBe("length");
});

test("parts keep paragraphs whole where they fit, and cut a long one at sentence ends", () => {
  // The estimate counts two ASCII characters a token, and one more for the blank line between units.
  expect(partsOf("One.\n\nTwo.\nThree.", 15)).toEqual(["One.\n\nTwo.\n\nThree."]);
  expect(partsOf("First sentence here. Second sentence here.", 15)).toEqual([
    "First sentence here.",
    "Second sentence here.",
  ]);
  expect(partsOf("x".repeat(70), 15).every((part) => estimateTokens(part) <= 15)).toBe(true);
  // Past the limit it stops, with one part more than the limit to show there is more.
  expect(partsOf("One.\nTwo.\nThree.\nFour.", 3, 2)).toEqual(["One.", "Two.", "Three."]);
});

test("the language is asked for again after the text", () => {
  const summary = summaryPrompt("Text", { kind: "selection", to: "ja" });
  expect(summary[1]?.content).toBe(`Text${reminder("Japanese")}`);
  expect(notesPrompt("Text", 1, 2, "ja")[1]?.content).toBe("Text\n\nNow write the notes in Japanese.");
});

test("notes prompts number their part", () => {
  expect(notesPrompt("Text", 2, 5, "de")[0]?.content).toMatch(
    /^The user sends part 2 of 5 of a longer text\. Write short notes in German/,
  );
});

test("cleaning drops Markdown and keeps numbered lists", () => {
  expect(cleanSummary("## Heading\n__Bold__ text\n1. First\n\n\n\n- Point")).toBe(
    "Heading\nBold text\n1. First\n\n• Point",
  );
});

test("a line written again is dropped and not counted", () => {
  expect(cleanSummary("Gist.\n- One\n- Two\n- Two\n* Two")).toBe("Gist.\n• One\n• Two");
  // Nor does it use up one of the five points.
  const repeated = "Gist.\n- a\n- a\n- b\n- c\n- d\n- e";
  expect(pastLastPoint(repeated)).toBe(-1);
  expect(pastLastPoint(`${repeated}\n- f`)).toBe(repeated.length + 1);
});

test("a reply ends where a sixth bullet point starts, and isn't marked as cut", async () => {
  const lines = ["The gist.", ...Array.from({ length: 9 }, (_, i) => `- Point ${i + 1}`)];
  // Streams the reply a line at a time and stops where stopAt says, as the host does.
  const send: Sender = (_request, handlers) => {
    let reply = "";
    for (const line of lines) {
      reply += `${reply ? "\n" : ""}${line}`;
      const at = handlers.stopAt?.(reply) ?? -1;
      if (at >= 0) {
        reply = reply.slice(0, at);
        handlers.onReply?.(reply);
        return { result: Promise.resolve({ text: reply, finishReason: "stopped" as const }), cancel: () => {} };
      }
      handlers.onReply?.(reply);
    }
    return { result: Promise.resolve({ text: reply, finishReason: "stop" as const }), cancel: () => {} };
  };
  const summary = await summarize("Some text.", options, send).result;
  expect(summary.text).toBe("The gist.\n• Point 1\n• Point 2\n• Point 3\n• Point 4\n• Point 5");
  expect(summary.cut).toBeUndefined();
});

test("pastLastPoint finds the sixth bullet of any kind, and not emphasis", () => {
  expect(pastLastPoint("Gist.\n• a\n- b\n* c\n• d\n• e")).toBe(-1);
  expect(pastLastPoint("Gist.\n• a\n- b\n* c\n• d\n• e\n• f")).toBe("Gist.\n• a\n- b\n* c\n• d\n• e\n".length);
  expect(pastLastPoint("**Gist.**\n• a\n• b\n• c\n• d\n• e\n**More**")).toBe(-1);
});

test("a gist written as a bullet point loses its bullet, and still leaves room for five more", () => {
  expect(cleanSummary("- The gist.\n- One\n- Two")).toBe("The gist.\n• One\n• Two");
  const six = "- Gist\n- a\n- b\n- c\n- d\n- e";
  expect(pastLastPoint(six)).toBe(-1);
  expect(pastLastPoint(`${six}\n- f`)).toBe(six.length + 1);
});

test("notes end at their sixth line, with no room for a gist", async () => {
  const text = Array.from({ length: 12 }, () => "word ".repeat(1000).trim()).join("\n\n");
  const ends: number[] = [];
  const send: Sender = (request, handlers) => {
    if (system(request).startsWith("The user sends part"))
      ends.push(handlers.stopAt?.("- a\n- b\n- c\n- d\n- e\n- f") ?? -1);
    return { result: Promise.resolve({ text: "- a note", finishReason: "stop" as const }), cancel: () => {} };
  };
  await summarize(text, options, send).result;
  expect(ends.length).toBeGreaterThan(1);
  for (const end of ends) expect(end).toBe("- a\n- b\n- c\n- d\n- e\n".length);
});

test("a page's title goes in the prompt on one line, cut short so it can't crowd out the text", () => {
  const [, message] = summaryPrompt("Text", { kind: "page", to: "en", title: `A\n title ${"t".repeat(20_000)}` });
  expect(message?.content).toBe(
    `Title: ${`A title ${"t".repeat(20_000)}`.slice(0, 299)}…\n\nText${reminder("English")}`,
  );
});

test("combining notes stops when a round doesn't make them shorter", async () => {
  // Paragraphs differ, since a line written again is dropped from a reply.
  const text = Array.from({ length: 30 }, (_, i) => `${i} ${"word ".repeat(1000).trim()}`).join("\n\n");
  // Notes as long as what they are on never shrink.
  const { send, requests } = scripted((request) =>
    system(request).startsWith("The user sends part") ? user(request) : "Summary.",
  );
  const summary = await summarize(text, options, send).result;
  expect(summary).toMatchObject({ text: "Summary.", partial: true });
  const last = requests.at(-1);
  expect(system(last)).toContain("notes on a long web page");
  expect(fitsContext(promptTokens(last?.messages ?? []), last?.maxTokens ?? 0)).toBe(true);
});
