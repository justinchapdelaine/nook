// A scripted stand-in for the WebLLM engine, built into the extension only by
// `npm run build:e2e` (see extension/wxt.config.ts). It "downloads" in a
// moment, keeps its download state in Cache Storage like WebLLM does, and
// "translates" by upper-casing the user's text, streamed in small pieces.
// Text containing these words changes how it replies:
//   "loop"  repeats "la " until stopped, to test the repetition guard
//   "slow"  streams slowly, to test cancelling a reply part-way
//   "markdown"  wraps the reply in Markdown emphasis, as small models do
//   "merge"     puts the reply's paragraphs on one line, as small models do
//   "stray"     the first try (temperature 0) drifts into Chinese, as Qwen does; the retry is fine
//   "lost"      every try drifts into Chinese
// The 0.8B model "downloads" over 3 s instead of 0.3 s, to test a download that outlives its page.
// A test can make the next load fail, as a real one can, by putting a
// HostError's code and message, as "code|message", in the fake cache under
// FAIL_NEXT_LOAD. A "gpu-memory" failure comes after the files are cached, as
// WebLLM's does. With SLOW_NEXT_CHECK in the fake cache, the next check of
// whether a model is downloaded takes 1.5 s.
//
// Tags marking inline formatting (<a id=1>…</a> as sent) stay as they are, as a good
// reply keeps them, unless the text contains "droptags", whose reply leaves them out,
// or "dropwords", whose reply leaves out its last tag and the words inside it.
//
// A request whose schema asks for "translations" is a page batch: each
// numbered text is upper-cased, with these words changing the reply:
//   "badbatch"  the batch reply is never valid, so each text goes on its own
//   "drift"     that text's translation drifts into Chinese, as Qwen does; alone it is fine
//   "echo"      that text comes back as it was, untranslated; alone it is fine
//   "slow"      the reply comes after 1 s
//
// A summary request (its system prompt starts "Summarize" or "The user sends notes")
// gets "Summary: " and the first five words of the text, upper-cased, or of its
// notes; notes on a part are "- NOTES ON PART n". "slow" streams slowly here too.
//
// Two tabs are alike when their titles start with the same word. A request for a group's
// name gets the first word of its first tab, such as "Recipe".
// Tab titles containing these words change the reply:
//   "badjson"  the reply is never valid JSON
//   "flaky"    the first try (temperature 0) is cut short, so not valid JSON; the retry is valid
//   "slow"     the reply comes after 2 s

import { EMBEDDER } from "../../extension/core/models";
import type { Engine } from "../../extension/core/runtime/engine";
import { HostError } from "../../extension/core/runtime/engine";
import type { HostErrorCode } from "../../extension/core/runtime/protocol";
import { fromWire, TAG, toWire } from "../../extension/core/tasks/tags";
import { CACHE, cacheKey, FAIL_NEXT_LOAD, SLOW_NEXT_CHECK } from "./fake-engine-keys";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Upper-cases the text around any tags, and drops the tags, or the last tag
 * with its words, when asked to. The tags come and go as HTML, as Nook
 * sends them (see toWire).
 */
const upper = (wire: string) => {
  const text = fromWire(wire);
  const drop = /\bdroptags\b/i.test(text);
  const reply = text.toUpperCase().replace(new RegExp(TAG.source, "gi"), (t) => (drop ? "" : t.toLowerCase()));
  return toWire(/\bdropwords\b/i.test(text) ? reply.replace(/<([ab]\d+)>[^<]*<\/\1>(?!.*<[ab]\d+>)/s, "") : reply);
};

/** "Downloads" a build, unless it's cached, in three steps of `stepMs`. */
async function fetchBuild(id: string, stepMs: number, onProgress: (text: string, fraction: number) => void) {
  const cache = await caches.open(CACHE);
  if (await cache.match(cacheKey(id))) return;
  for (const fraction of [0, 0.5, 1]) {
    onProgress(`Fetching ${id}`, fraction);
    await sleep(stepMs);
  }
  await cache.put(cacheKey(id), new Response("weights"));
}

const firstWord = (title: string) => (title.match(/[\p{L}\p{N}]+/u)?.[0] ?? "Other").toLowerCase();

export function createEngine(): Engine {
  return {
    hasF16: async () => false,
    async isCached(build) {
      const cache = await caches.open(CACHE);
      if (await cache.delete(SLOW_NEXT_CHECK)) await sleep(1500);
      return (await cache.match(cacheKey(build.id))) !== undefined;
    },
    async load(build, onProgress) {
      const cache = await caches.open(CACHE);
      const failure = await cache.match(FAIL_NEXT_LOAD);
      await cache.delete(FAIL_NEXT_LOAD);
      const [code, message = ""] = failure ? (await failure.text()).split("|") : [];
      const fail = () => new HostError(code as HostErrorCode, message);
      // WebLLM loses the GPU only after every file is cached; other failures stop the download.
      if (code && code !== "gpu-memory") throw fail();
      await fetchBuild(build.id, build.id.startsWith("Qwen3.5-0.8B") ? 1000 : 100, onProgress);
      if (code) throw fail();
      onProgress(`Loaded ${build.id}`, 1);
    },
    unload: async () => {},
    loadEmbedder: (build, onProgress) => fetchBuild(build.id, 20, onProgress),
    unloadEmbedder: async () => {},
    /** Texts whose titles start with the same word point the same way; others are unrelated. */
    async embed(texts) {
      const words = texts.map((text) => firstWord(text.slice(EMBEDDER.instruction.length)));
      const known = [...new Set(words)];
      return words.map((word) => known.map((each) => (each === word ? 1 : 0)));
    },
    async remove(build) {
      await (await caches.open(CACHE)).delete(cacheKey(build.id));
    },
    async generate(request, onDelta, signal) {
      const text = request.messages.at(-1)?.content ?? "";
      // The schema's one required property says which task this is.
      const task = request.jsonSchema
        ? (JSON.parse(request.jsonSchema) as { required: string[] }).required[0]
        : undefined;
      if (task === "translations") {
        const texts = Object.values(JSON.parse(text) as Record<string, string>);
        if (/\bslow\b/i.test(text)) await sleep(1000);
        if (signal.aborted) return { finishReason: "abort" };
        onDelta(
          /\bbadbatch\b/i.test(text)
            ? '{"translations":['
            : JSON.stringify({
                translations: Object.fromEntries(
                  texts.map((t, i) => [
                    String(i + 1),
                    /\becho\b/i.test(t) ? t : (/\bdrift\b/i.test(t) ? "猫" : "") + upper(t),
                  ]),
                ),
              }),
        );
        return { finishReason: "stop" };
      }
      if (task === "name") {
        if (/\bslow\b/i.test(text)) await sleep(2000);
        if (signal.aborted) return { finishReason: "abort" };
        onDelta(fakeName(text, request.temperature));
        return { finishReason: "stop" };
      }
      if (task !== undefined) throw new Error(`The fake engine knows no task with a "${task}" reply`);
      const instructions = request.messages[0]?.content ?? "";
      const part = instructions.match(/^The user sends part (\d+)/)?.[1];
      const summary = part
        ? `- NOTES ON PART ${part}`
        : /^(Summarize|The user sends notes)/.test(instructions)
          ? `Summary: ${text
              .replace(/^Title: .*\n\n/, "")
              .split(/\s+/)
              .slice(0, 5)
              .join(" ")
              .toUpperCase()}`
          : undefined;
      const looping = !summary && /\bloop\b/i.test(text);
      const delay = /\bslow\b/i.test(text) ? 300 : 10;
      const merged = /\bmerge\b/i.test(text) ? upper(text).replace(/\s+/g, " ") : upper(text);
      const drifts = /\blost\b/i.test(text) || (/\bstray\b/i.test(text) && request.temperature === 0);
      const translated = (drifts ? "猫" : "") + merged;
      const reply = summary ?? (/\bmarkdown\b/i.test(text) ? `*${translated}*` : translated);
      for (let i = 0; looping || i < reply.length; i += 3) {
        if (signal.aborted) return { finishReason: "abort" };
        if (i / 3 >= request.maxTokens) return { finishReason: "length" };
        onDelta(looping ? "la " : reply.slice(i, i + 3));
        await sleep(delay);
      }
      return { finishReason: "stop" };
    },
  };
}

/** Names a tab group by the first word of its first title. */
function fakeName(prompt: string, temperature: number): string {
  if (/badjson/i.test(prompt)) return "{ not json";
  if (/flaky/i.test(prompt) && temperature === 0) return '{"name":"Gar';
  const word = firstWord(prompt);
  return JSON.stringify({ name: word[0]?.toUpperCase() + word.slice(1) });
}
