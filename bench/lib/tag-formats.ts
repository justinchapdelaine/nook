// Ways of writing Nook's formatting tags on the wire, for E9: the text
// keeps Nook's own <a1>…</a1> tags everywhere else, and only what the model
// sees and writes is swapped. A request's tags are rewritten into the
// format before it is sent, and the reply's back into Nook's tags, so
// Nook's checks, repair and fallbacks run on the reply unchanged. Pure, so
// the unit tests run it in Node.

import { fromWire, TAG, type TagKind, tag, toWire } from "../../extension/core/tasks/tags";

export interface TagFormat {
  /** A text with Nook's tags, written in this format. */
  encode(text: string): string;
  /**
   * A reply in this format, written with Nook's tags. `kinds` gives each
   * tag number's kind in the text sent, for a format that leaves the kind
   * out. What can't be read as a tag is left as the model wrote it.
   */
  decode(reply: string, kinds: ReadonlyMap<number, TagKind>): string;
}

/** Nook's own <a1>…</a1> tags, as the model saw them up to Nook 0.9.0. */
export const nookTags: TagFormat = { encode: (text) => text, decode: (reply) => reply };

/** Real HTML names, <a id=1>…</a> and <b id=2>…</b>: what Nook sends (see toWire in tags.ts). */
export const htmlTags: TagFormat = { encode: toWire, decode: fromWire };

/** Numbered brackets with no kind: [1]…[/1]. A number the text didn't have reads as a link, which the check then turns down. */
export const bracketTags: TagFormat = {
  encode: (text) => text.replace(TAG, (_, slash: string, _kind: string, id: string) => `[${slash}${id}]`),
  decode: (reply, kinds) =>
    reply.replace(/\[\s*(\/?)\s*([1-9]\d*)\s*\]/g, (_, slash: string, id: string) =>
      tag(kinds.get(Number(id)) ?? "a", Number(id), slash === "/"),
    ),
};

/** Each tag number's kind in a text with Nook's tags. */
export const kindsOf = (text: string) =>
  new Map([...text.matchAll(TAG)].map(([, , kind, id]) => [Number(id), kind as TagKind]));
