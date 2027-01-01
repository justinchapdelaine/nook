// translate() and translateBlock(): turn text into requests to the
// translation model, stream the answers back through the shared host
// connection (see host.ts), and check them. Features call these and never
// see the model or the host.
import { TRANSLATOR } from "../models";
import type { PendingRequest } from "../runtime/client";
import type { ChatMessage, Priority } from "../runtime/protocol";
import { flatten } from "./budget";
import { type CheckedReply, checkedRequest, usable } from "./checked";
import { TaskError } from "./host";
import { keepTags } from "./keep-tags";
import { languageName, translated } from "./language";
import { areItems, joinLines, middle, replyLines, runsOn, spread } from "./lines";
import { joinLinks, splitLinks } from "./link-phrases";
import { fromWire, hasTags, replyTagsFor, stripTags, toWire, wireable } from "./tags";

/** Reply tokens per source character: a token is at least one character in every language Nook offers, and a translation rarely runs past 1.5 times the source's length. */
const TOKENS_PER_CHAR = 1.5;
/** Reply tokens on top, for a short text's reply. */
const REPLY_BASE_TOKENS = 64;

/**
 * Longest text one request takes. With the prompt and the longest reply it
 * gets, it fits the translation model's context window even for Chinese or
 * Japanese at a token a character (translate.test.ts checks it).
 */
export const MAX_INPUT_CHARS = 1200;

/** A token limit sized to the input, so a reply stuck repeating itself stops soon. */
const maxTokensFor = (text: string) => Math.ceil(text.length * TOKENS_PER_CHAR) + REPLY_BASE_TOKENS;

/** The tag rule without its example (Nook Bench E9's `html`). */
export const TAG_RULE_ALONE =
  "Some of the text has HTML tags such as <a id=1>…</a> or <b id=2>…</b> around words. Translate the words inside a tag like every other word, and put the tag around their translation. Copy each tag itself exactly, and don't add, remove or renumber tags.";

/**
 * What the prompt says about tags, written as the model sees them (see
 * toWire in tags.ts). Small models took "keep every tag exactly as written"
 * to cover the words inside a tag too, and left linked words untranslated
 * ("Africa du Nord"), so the rule says the words are translated like any
 * other, and the example shows a name kept and words translated inside
 * their tags. Nook Bench E9 compares it with other wordings and formats.
 */
export const TAG_RULE = `${TAG_RULE_ALONE} For example, in "<a id=1>New York</a> is a <b id=2>big city</b>", <a id=1> stays around the name and <b id=2> goes around the translation of "big city".`;

/** The end of the maker's own prompt. */
const REPLY_RULE = "Note that you should only output the translated result without any additional explanation";

/** Shorter pieces of the tag rule, such as its example's "New York", could be a real translation. */
const MIN_MARK_CHARS = 20;

/**
 * What gives away a reply that copied the tag rule: the rule's words, cut
 * at its tags and sentence ends, since a copy can be of any part of it, and
 * the tags it shows with "…" inside, as replyTagsFor reads them, which stay
 * the same if the rule comes back translated.
 */
const RULE_MARKS = [
  ...TAG_RULE.split(/<[^>]*>|(?<=\.) /)
    .map((piece) => piece.trim())
    .filter((piece) => piece.length >= MIN_MARK_CHARS),
  ...(fromWire(TAG_RULE).match(/<([ab]\d)>…<\/\1>/g) ?? []),
];

/**
 * Whether a reply holds part of the prompt that `source` doesn't: now and
 * then the model translates or copies it along with the text. The tag rule
 * counts only for a text with tags, whose prompt has it: a page about HTML
 * may well have a sentence of it as its own translation. Dots count as "…"
 * in both, as a model may write either.
 */
export function copiesPrompt(source: string, reply: string): boolean {
  const oneDots = (text: string) => text.replace(/\.{3,}|…+/g, "…");
  const [own, copy] = [oneDots(source), oneDots(reply)];
  return [REPLY_RULE, ...(hasTags(source) ? RULE_MARKS : [])].some(
    (mark) => copy.includes(mark) && !own.includes(mark),
  );
}

/**
 * The translation model's own prompt, as its maker words it: one user
 * message, no system message, and one text a request. Naming the source
 * language, when it's known, gets single words translated that otherwise
 * come back as they were ("Petite", "Sombre"). Nook's tag rule goes in
 * front of a text with tags, which kept more of them than the maker's own
 * prompt for markup (docs/bench-results.md).
 */
export function translatePrompt(text: string, from: string | undefined, to: string): ChatMessage[] {
  const rule = hasTags(text) ? `${TAG_RULE}\n\n` : "";
  const source = from ? `${languageName(from)} ` : "";
  return [
    {
      role: "user",
      content: `${rule}Translate the following ${source}text into ${languageName(to)}. ${REPLY_RULE}:\n\n${toWire(text)}`,
    },
  ];
}

export interface TranslateOptions {
  priority: Priority;
  /** Source language, when known. */
  from?: string;
  to: string;
  /**
   * Whether a reply that copied the prompt comes back at once, rather than
   * be asked for again the same way: for a caller that sends the text again
   * without tags (see ask).
   */
  passCopies?: boolean;
  /** Called with the whole translation so far, each time it grows. */
  onText?(text: string): void;
  /** Called while the model loads, with a fraction from 0 to 1, or undefined while the request waits for a download. */
  onLoading?(fraction: number | undefined): void;
}

/** `unsure` is set when the reply, asked for twice, was still empty, in the wrong script or untranslated (see checksOut). */
export type Translation = CheckedReply;

/**
 * Tidies a reply for `source`. Small models wrap titles in Markdown emphasis
 * even when asked not to, and Nook shows plain text, so asterisks the source
 * didn't have are dropped. The reply's tags come back in Nook's own
 * spelling (see replyTagsFor).
 */
export function cleanerFor(source: string): (reply: string) => string {
  const tags = replyTagsFor(source);
  const stars = !source.includes("*");
  return (reply) => (stars ? tags(reply).replaceAll("*", "") : tags(reply)).trim();
}

/** The request for one text, as translate() sends it (Nook Bench sends the same). */
export const translateRequest = (text: string, from: string | undefined, to: string) => ({
  messages: translatePrompt(text, from, to),
  maxTokens: maxTokensFor(text),
});

/** Translates one text. A reply that doesn't check out (see checksOut) is asked for once more, a little less strictly. */
export function translate(text: string, options: TranslateOptions): PendingRequest<Translation> {
  const { from, to } = options;
  return checkedRequest(
    { family: TRANSLATOR.id, priority: options.priority, ...translateRequest(text, from, to) },
    text,
    {
      clean: cleanerFor(text),
      checksOut: (reply) => (options.passCopies && copiesPrompt(text, reply)) || checksOut(reply, text, from, to),
      onText: options.onText,
      onLoading: options.onLoading,
    },
  );
}

/**
 * Whether a translation of `text` is usable and, when the source language is
 * known, not still in it. Tags don't count.
 */
async function checksOut(reply: string, text: string, from: string | undefined, to: string): Promise<boolean> {
  if (copiesPrompt(text, reply)) return false;
  // Both checks read the words, not the tags around them.
  const [translation, source] = [stripTags(reply), stripTags(text)];
  // Line breaks the source had don't make the reply a list of names (see inWrongScript).
  const read = source.includes("\n") ? flatten(translation) : translation;
  return usable(read, source, to) && (!from || (await translated(translation, source, from, to)));
}

/** As for translate(), for text put in the page once it's whole. */
type BlockOptions = Omit<TranslateOptions, "onText" | "passCopies">;

/** What settleBlock makes of a text. */
export interface BlockResult {
  /** The translation as it goes in the page (see keepTags), or undefined when it failed. */
  translation?: string;
  /** The first reply as the model wrote it, tags and all, even when the text was sent again. */
  reply?: string;
  /** Whether the text was sent again without its tags, because a tag took words with it (see droppedWords) or the reply copied the prompt (see copiesPrompt). */
  retried: boolean;
}

/**
 * What settleLines does with a text of one line, for Nook Bench, which also
 * reads what the model replied and whether the text was sent again. `send`
 * gives a text's translation, tags and all, or undefined when it has none
 * that can be used.
 */
export async function settleBlock(
  text: string,
  send: (text: string) => Promise<string | undefined>,
): Promise<BlockResult> {
  const { sent, reply, copied } = await ask(asSent(text), send);
  const result = await settleReply(sent, reply, send);
  const settled = copied === undefined ? result : { ...result, reply: copied, retried: true };
  const { translation } = settled;
  return translation === undefined ? settled : { ...settled, translation: splitLinks(text, translation) };
}

/** A text as it is sent. Links that read as one phrase go as one, so their words can change places (see joinLinks). APART goes as a space. */
const asSent = (text: string) => flatten(joinLinks(text));

/** Whether a text has tags, and Nook put them there: they can be taken out to ask again. */
const marked = (text: string) => hasTags(text) && wireable(text);

/**
 * Sends a text, and gives it as last sent with its reply, if it has one that
 * can be used. When the reply copies part of the prompt, a text with tags
 * goes again without them, and so without the tag rule there is to copy;
 * `copied` is then that first reply. A copy in the reply to a text without
 * tags, or with tags the page wrote itself, which must stay, is no reply.
 */
async function ask(
  text: string,
  send: (text: string) => Promise<string | undefined>,
): Promise<{ sent: string; reply: string | undefined; copied?: string }> {
  const reply = await send(text);
  if (reply === undefined || !copiesPrompt(text, reply)) return { sent: text, reply };
  if (!marked(text)) return { sent: text, reply: undefined };
  console.warn("Nook: a reply copied part of the prompt; translating the text again without tags", reply);
  return { ...(await ask(stripTags(text), send)), copied: reply };
}

/** What settleBlock makes of the reply to a text as sent, before its joined links are told apart (see splitLinks). */
async function settleReply(
  sent: string,
  reply: string | undefined,
  send: (text: string) => Promise<string | undefined>,
): Promise<BlockResult> {
  if (reply === undefined) return { retried: false };
  const kept = keepTags(sent, reply);
  if (kept !== undefined) return { translation: kept, reply, retried: false };
  // The reply may have lost words with a tag: the text goes again without tags, and fails rather than miss words.
  console.warn("Nook: a reply left out a tag and maybe its words; translating the text again without tags", reply);
  const { sent: plain, reply: again } = await ask(stripTags(sent), send);
  // Tags a model writes into a reply to text with none are stripped, as for any such reply.
  return { translation: again === undefined ? undefined : keepTags(plain, again), reply, retried: true };
}

/**
 * settleBlock for the lines of a text: a translation for each, or undefined
 * for one that failed. The lines go together. A reply with as many is taken
 * line for line. One of a single line is a sentence that ran over the
 * breaks, and is laid out over the same lines (see spread); so is one with a
 * line for each sentence of running text. Any other can't be matched with
 * the lines, so each half goes on its own. So does each half of lines that
 * failed together, but only once (`failed`), so text the model can't
 * translate doesn't hold up the rest of the page.
 */
export async function settleLines(
  lines: readonly string[],
  send: (text: string) => Promise<string | undefined>,
  failed = false,
): Promise<(string | undefined)[]> {
  const { sent: text, reply } = await ask(lines.map(asSent).join("\n"), send);
  const sent = text.split("\n");
  const replies = reply === undefined ? [] : replyLines(reply);
  /** The translation of some of the lines, read as one text, laid out over them. */
  const settle = async (part: readonly string[], text: string | undefined) => {
    const { translation } = await settleReply(joinLines(part), text, send);
    return translation === undefined ? part.map(() => undefined) : spread(flatten(translation), part);
  };
  const settled: (string | undefined)[] = [];
  if (lines.length === 1) {
    settled.push(...(await settle(sent, reply)));
  } else if (replies.length === lines.length) {
    for (const [i, line] of sent.entries()) settled.push(...(await settle([line], replies[i])));
  } else if (replies.length < lines.length && (replies.length === 1 ? !areItems(lines) : runsOn(lines))) {
    const laidOut = await settle(sent, replies.length > 0 ? joinLines(replies) : undefined);
    // Lines left with no words: the reply left some out.
    if (laidOut.every((line) => line !== "")) settled.push(...laidOut);
  }
  const translations = settled.map((each, i) => (each === undefined ? undefined : splitLinks(lines[i] ?? "", each)));
  const nothing = translations.every((each) => each === undefined);
  if (lines.length === 1 || !nothing) return translations;
  const fails = reply === undefined || settled.length > 0;
  if (fails && failed) return lines.map(() => undefined);
  const cut = middle(lines);
  return [
    ...(await settleLines(lines.slice(0, cut), send, fails)),
    ...(await settleLines(lines.slice(cut), send, fails)),
  ];
}

/**
 * Translates one text of a page (a block, or a piece of one), given as its
 * lines, into as many (see settleLines). A line is undefined when its
 * translation, asked for twice, still came back empty, in the wrong script
 * or untranslated (see translated), or was cut short, which would lose the
 * rest. A host failure rejects with TaskError.
 *
 * A text with tags (see tags.ts) gets its translation with the same tags,
 * or, when the reply dropped or moved some that repairTags can't put back,
 * with none: the translation then goes in as plain text. When a dropped tag
 * may have taken its words with it, or the reply copied part of the prompt,
 * the text is translated again without tags.
 */
export function translateBlock(
  lines: readonly string[],
  options: BlockOptions,
): PendingRequest<(string | undefined)[]> {
  let cancelled = false;
  let current: PendingRequest<unknown> | undefined;
  const send = async (sent: string): Promise<string | undefined> => {
    if (cancelled) throw new TaskError("Cancelled", "cancelled");
    const request = translate(sent, { ...options, passCopies: marked(sent) });
    current = request;
    const { text: translation, cut, unsure } = await request.result;
    // A reply that copied the prompt may be cut short for its length; ask() must see it all the same.
    if (copiesPrompt(sent, translation)) return translation;
    return cut || unsure ? undefined : translation;
  };
  return {
    result: settleLines(lines, send),
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}
