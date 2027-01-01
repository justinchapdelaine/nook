// Inline formatting through translation (E9): runs page translation
// requests, as Nook sends them or, for the chat models, in batches as Nook
// once sent them (see batch-prompt.ts), on sentences with a link and bold text marked by
// tags, with the prompt's tag rule worded a few ways, and scores what each
// keeps: tags kept, put back by the repair step, or lost; texts sent again
// without tags because a tag took words with it; words inside tags left
// untranslated; and chrF against plain translation. It imports the reply
// check and the tag checks from `extension/`, so the numbers describe what
// Nook does. Pure apart from the requests, so the
// unit tests run it in Node.

import { placeTags, repairTags, tagWords } from "../../extension/core/tasks/keep-tags";
import type { TagTree } from "../../extension/core/tasks/tags";
import {
  allTags,
  checkTags,
  fromWire,
  hasTags,
  parseTags,
  plainOf,
  stripTags,
  tidyTags,
} from "../../extension/core/tasks/tags";
import {
  cleanerFor,
  translateRequest as nookRequest,
  TAG_RULE,
  TAG_RULE_ALONE,
} from "../../extension/core/tasks/translate";
import type { BatchSender } from "./batch-prompt";
import { batchRequest, batchTranslations, fitsBatch, translateRequest } from "./batch-prompt";
import { corpusChrf } from "./chrf";
import type { ChatMessage } from "./protocol";
import { bracketTags, htmlTags, kindsOf, nookTags, type TagFormat } from "./tag-formats";

export type Send = (request: {
  messages: ChatMessage[];
  maxTokens: number;
  jsonSchema?: string;
}) => Promise<{ text: string; totalMs: number; finishReason?: string | null }>;

/** How a model is asked: `oneByOne` is Nook's translation model, which gets the requests Nook sends, one per text; without it, a chat model gets batches. */
interface Asks {
  send: Send;
  oneByOne: boolean;
}

export interface FormattingItem {
  /** The text as Nook sends it, tags and all. */
  source: string;
  /** The same text without formatting. */
  plain: string;
  /** A reference translation of the plain text. */
  reference: string;
}

/** The page's own check that a translation isn't still in the source language (see batchTranslations' `accept`). */
export type Accept = (translation: string, text: string) => Promise<boolean>;

/** The rule up to Nook 0.9.0, when the model saw Nook's own <a1> tags. */
const NUMBERED_RULE =
  "Some of the text has numbered tags such as <a1>…</a1> or <b2>…</b2> around words. Translate the words inside a tag like every other word, and put the tag around their translation. Copy each tag itself exactly, and don't add, remove or renumber tags.";

/**
 * Ways of wording the tag rule with Nook's own <a1> tags, compared by E9
 * before the tags went as HTML. `numbered` is the rule Nook had then;
 * `previous` the rule before linked words came back untranslated;
 * `example` the rule with an example that needs no target language. The
 * last three were added when Gemma 4 E2B, which translates well, left out
 * every tag in most sentences: `required` says why the tags matter,
 * `notMarkup` says they aren't markup for the "plain text" instruction to
 * strip, and `check` asks for a last look before replying.
 */
export const TAG_RULES = {
  numbered: NUMBERED_RULE,
  previous:
    "Some of the text has numbered tags such as <a1>…</a1> or <b2>…</b2> around words. Keep every tag exactly as written, around the translation of the words it surrounds, and don't add, remove or renumber tags.",
  example: `${NUMBERED_RULE} For example, in "<a1>New York</a1> is a <b2>big city</b2>", <a1> stays around the name and <b2> goes around the translation of "big city".`,
  required: `${NUMBERED_RULE} The tags mark links and bold text on the page, so a translation that leaves one out is wrong.`,
  notMarkup:
    "Some of the text has numbered tags such as <a1>…</a1> or <b2>…</b2> around words. They are not Markdown or HTML to remove: they are part of the plain text, and every one must be in the reply. Translate the words inside a tag like every other word, and put the same tag around their translation. Don't add, remove or renumber tags.",
  check: `${NUMBERED_RULE} Before you reply, check that every opening and closing tag in the text is also in your translation.`,
} as const satisfies Record<string, string>;

/**
 * What E9 compares: a tag rule, and how the tags are written on the wire
 * (see tag-formats.ts). `shipped` is what Nook sends: HTML tags with a
 * worked example. The wordings use Nook's own <a1> tags, as Nook did up to
 * 0.9.0; `html` is the shipped rule without its example, and `brackets`
 * numbered markers with no kind.
 */
const VARIANTS = {
  shipped: { rule: TAG_RULE, format: htmlTags },
  ...(Object.fromEntries(Object.entries(TAG_RULES).map(([name, rule]) => [name, { rule, format: nookTags }])) as Record<
    keyof typeof TAG_RULES,
    Variant
  >),
  html: { rule: TAG_RULE_ALONE, format: htmlTags },
  brackets: {
    rule: "Some of the text has numbered markers such as [1]…[/1] or [2]…[/2] around words. Translate the words inside a marker like every other word, and put the marker around their translation. Copy each marker itself exactly, and don't add, remove or renumber markers.",
    format: bracketTags,
  },
} satisfies Record<string, Variant>;

export type VariantName = keyof typeof VARIANTS;

interface Variant {
  rule: string;
  format: TagFormat;
}

/** The variants E9 runs unless asked for every wording: the shipped rule, the rule before it, its best wording for Gemma, and the other formats. */
export const MAIN_VARIANTS: readonly VariantName[] = ["shipped", "numbered", "example", "html", "brackets"];

/**
 * A reply in the variant's format with Nook's tags. A batch's reply is read
 * text by text, each with its own text's tag kinds, since every text
 * numbers its tags from 1.
 */
function decodeReply(reply: string, user: string, format: TagFormat, batch: boolean): string {
  if (format === nookTags) return reply;
  if (!batch) return format.decode(reply, kindsOf(user));
  const texts = JSON.parse(user) as Record<string, string>;
  try {
    const parsed = JSON.parse(reply) as { translations?: Record<string, unknown> };
    const translations = Object.entries(parsed.translations ?? {}).map(([key, value]) => [
      key,
      typeof value === "string" ? format.decode(value, kindsOf(texts[key] ?? "")) : value,
    ]);
    return JSON.stringify({ ...parsed, translations: Object.fromEntries(translations) });
  } catch {
    // A reply that isn't JSON fails Nook's own check either way; its tags are read as well as they can be.
    return format.decode(reply, kindsOf(user));
  }
}

/**
 * A request's text, or each text of a batch, changed by `change`. A batch is changed text by text, since every
 * text numbers its tags from 1, and toWire leaves tags alone in a text that has the same number twice.
 */
const mapTexts = (user: string, batch: boolean, change: (text: string) => string) =>
  batch
    ? JSON.stringify(JSON.parse(user), (_, value) => (typeof value === "string" ? change(value) : value))
    : change(user);

/**
 * `send` with the shipped tag rule in each prompt swapped for the variant's,
 * the request's tags written in its format and the reply's read back into
 * Nook's. A prompt with tags that lacks the rule stops the run, so a variant
 * can't quietly measure the shipped wording.
 */
const withVariant =
  (send: Send, { rule, format }: Variant): Send =>
  async (request) => {
    const system = request.messages.find((m) => m.role === "system");
    const batch = request.jsonSchema !== undefined;
    // Nook sends its tags as HTML (see toWire); the variant starts from Nook's own.
    const user = mapTexts(request.messages.at(-1)?.content ?? "", batch, fromWire);
    if (!hasTags(user)) return send(request);
    if (!system?.content.includes(TAG_RULE)) throw new Error("E9: the prompt no longer holds the shipped tag rule");
    const reply = await send({
      ...request,
      messages: request.messages.map((m) =>
        m === system
          ? { ...m, content: m.content.replace(TAG_RULE, rule) }
          : m.role === "user"
            ? { ...m, content: mapTexts(user, batch, format.encode) }
            : m,
      ),
    });
    return { ...reply, text: decodeReply(reply.text, user, format, batch) };
  };

/**
 * Translates texts through batchTranslations: one by one, or in batches as
 * fitsBatch makes them, with a batch whose reply doesn't check out sent text
 * by text. A text whose reply may have lost words with a tag goes again
 * without tags. Returns the replies as the model wrote them
 * and the translations as Nook would place them ("" for a text Nook would
 * leave untranslated, which scores as lost), and the time per text.
 */
async function translateAll(
  texts: readonly string[],
  from: string | undefined,
  to: string,
  { send, oneByOne }: Asks,
  accept: Accept,
) {
  const single = oneByOne ? nookRequest : translateRequest;
  let ms = 0;
  const timed = async (request: Parameters<Send>[0], clean = (reply: string) => reply) => {
    const reply = await send(request);
    ms += reply.totalMs;
    return { text: clean(reply.text), cut: reply.finishReason === "length" };
  };
  const sender: BatchSender = {
    batch: (batch) => timed(batchRequest(batch, from, to)),
    single: (text) => timed(single(text, from, to), cleanerFor(text)),
  };
  const replies: string[] = [];
  const placed: string[] = [];
  let batchesRedone = 0;
  let retried = 0;
  for (let i = 0; i < texts.length; ) {
    const batch = [texts[i++] as string];
    while (!oneByOne && i < texts.length && fitsBatch(batch, texts[i] as string)) batch.push(texts[i++] as string);
    const result = await batchTranslations(batch, to, sender, accept);
    replies.push(...result.replies.map((t) => t ?? ""));
    placed.push(...result.translations.map((t) => t ?? ""));
    if (result.redone) batchesRedone++;
    retried += result.retried;
  }
  return { replies, placed, msPerText: ms / texts.length, batchesRedone, retried };
}

/** Each tag's text, by its number. */
const tagTexts = (tree: TagTree) => new Map(allTags(tree).map((n) => [n.id, plainOf(n)]));

const normal = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();

/** Whether `part` occurs in `text` as whole words, not inside a longer word ("art" in "partie"). */
const inWords = (text: string, part: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(part)}(?![\\p{L}\\p{N}])`, "u").test(text);

/**
 * Tags whose words came back as they were sent, in a reply that kept its
 * tags: words in the source language left inside a link or bold text. Words
 * the reference also has as they are (a name, a number) don't count.
 */
function untranslatedTags(source: string, reply: string, reference: string) {
  const sent = parseTags(source);
  const got = parseTags(reply);
  if ("problem" in sent || "problem" in got) return { checked: 0, untranslated: [] as string[] };
  const before = tagTexts(sent);
  const after = tagTexts(got);
  const untranslated: string[] = [];
  let checked = 0;
  for (const [id, text] of before) {
    if (!/\p{L}/u.test(text)) continue;
    checked++;
    const same = normal(after.get(id) ?? "") === normal(text);
    if (same && !inWords(normal(reference), normal(text))) untranslated.push(text.trim());
  }
  return { checked, untranslated };
}

/**
 * Nook's second step for translations that went in without their tags:
 * each tag's words, translated on their own as the page sends them, are placed with placeTags. Counts the sentences that got any tag
 * back and the tags (with words) put back of those lost, with samples to
 * check by eye, since nothing says where a tag belongs in a translation.
 */
async function restoreTags(
  items: readonly FormattingItem[],
  placed: readonly string[],
  from: string,
  to: string,
  asks: Asks,
) {
  const lost = items.flatMap((item, i) => {
    const translation = placed[i] ?? "";
    return translation && hasTags(item.source) && !hasTags(translation)
      ? [{ item, translation, words: tagWords(item.source) }]
      : [];
  });
  const snippets = [...new Set(lost.flatMap(({ words }) => words))];
  // No check that the words changed: a name stays a name.
  const alone = await translateAll(snippets, from, to, asks, async () => true);
  const translations = new Map(
    snippets.flatMap((text, i) => (alone.placed[i] ? [[text, alone.placed[i]] as const] : [])),
  );
  let sentences = 0;
  let tagsLost = 0;
  let tagsBack = 0;
  const samples: { source: string; restored: string }[] = [];
  for (const { item, translation, words } of lost) {
    tagsLost += words.length;
    const restored = placeTags(item.source, translation, translations);
    if (!restored) continue;
    sentences++;
    tagsBack += tagWords(restored).length;
    if (samples.length < 12) samples.push({ source: item.source, restored });
  }
  return {
    sentencesLost: lost.length,
    sentences,
    tagsLost,
    tagsBack,
    msPerSentence: lost.length ? (alone.msPerText * snippets.length) / lost.length : null,
    samples,
  };
}

/** Scores one wording of the tag rule into one language. */
async function scoreRule(items: readonly FormattingItem[], from: string, to: string, asks: Asks, accept: Accept) {
  const tagged = await translateAll(
    items.map((i) => i.source),
    from,
    to,
    asks,
    accept,
  );
  const restoring = await restoreTags(items, tagged.placed, from, to, asks);
  let kept = 0;
  let repairedCount = 0;
  let tagsChecked = 0;
  const problems: Record<string, number> = {};
  const repairs: { source: string; reply: string; repaired: string }[] = [];
  const losses: { source: string; reply: string; problem: string }[] = [];
  const untranslated: string[] = [];
  for (const [i, item] of items.entries()) {
    // Tags in another case or with spaces count as kept, as they do in Nook (see keepTags).
    const reply = tidyTags(tagged.replies[i] ?? "");
    const check = checkTags(item.source, reply);
    const repaired = check.ok ? undefined : repairTags(item.source, reply);
    if (check.ok) kept++;
    else if (repaired) {
      repairedCount++;
      if (repairs.length < 6) repairs.push({ source: item.source, reply, repaired });
    } else {
      problems[check.problem] = (problems[check.problem] ?? 0) + 1;
      if (losses.length < 6) losses.push({ source: item.source, reply, problem: check.problem });
      continue;
    }
    const left = untranslatedTags(item.source, repaired ?? reply, item.reference);
    tagsChecked += left.checked;
    untranslated.push(...left.untranslated);
  }
  const references = items.map((i) => i.reference);
  return {
    kept,
    repaired: repairedCount,
    lost: items.length - kept - repairedCount,
    problems,
    retried: tagged.retried,
    restore: restoring,
    tagsChecked,
    untranslatedTags: untranslated.length,
    chrf: {
      tagged: corpusChrf(tagged.replies.map(stripTags), references),
      placed: corpusChrf(tagged.placed.map(stripTags), references),
    },
    msPerText: tagged.msPerText,
    batchesRedone: tagged.batchesRedone,
    untranslated: untranslated.slice(0, 12),
    repairs,
    losses,
  };
}

/**
 * Runs E9 for one target language: plain translation once, then each
 * variant of the tags (see VARIANTS). The variants are for the chat models'
 * prompts, so a model asked `oneByOne` (see Asks) only gets the shipped one.
 */
export async function scoreFormatting(
  items: readonly FormattingItem[],
  from: string,
  to: string,
  send: Send,
  status: (message: string) => void,
  accept: Accept = async () => true,
  names: readonly VariantName[] = Object.keys(VARIANTS) as VariantName[],
  oneByOne = false,
) {
  status(`to ${to}: plain`);
  const plain = await translateAll(
    items.map((i) => i.plain),
    from,
    to,
    { send, oneByOne },
    accept,
  );
  const references = items.map((i) => i.reference);
  const variants: Partial<Record<VariantName, Awaited<ReturnType<typeof scoreRule>>>> = {};
  for (const name of oneByOne ? (["shipped"] as const) : names) {
    status(`to ${to}: tagged, ${name}`);
    const asks = { send: oneByOne ? send : withVariant(send, VARIANTS[name]), oneByOne };
    variants[name] = await scoreRule(items, from, to, asks, accept);
  }
  return {
    count: items.length,
    plain: {
      chrf: corpusChrf(plain.placed, references),
      msPerText: plain.msPerText,
      batchesRedone: plain.batchesRedone,
    },
    variants,
  };
}
