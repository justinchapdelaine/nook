// Other ways of writing Nook's formatting tags on the wire, for E9: the
// text keeps Nook's own <a1>…</a1> tags everywhere else, and only what the
// model sees and writes is swapped. A request's tags are rewritten into the
// format before it is sent, and the reply's back into Nook's tags, so
// Nook's checks, repair and fallbacks run on the reply unchanged. Pure, so
// the unit tests run it in Node.

import { TAG, type TagKind } from "../../extension/core/tasks/tags";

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

/** Nook's own tags, as sent today. */
export const nookTags: TagFormat = { encode: (text) => text, decode: (reply) => reply };

/**
 * Real HTML names: <a id=1>…</a> for a link, <b id=2>…</b> for other
 * formatting. The number goes on the opening tag only, as in HTML, so a
 * closing tag closes the latest open tag of its name. The id has no quotes,
 * since a batch goes as JSON, where quotes would come back escaped.
 */
export const htmlTags: TagFormat = {
  encode: (text) =>
    text.replace(TAG, (_, slash: string, kind: string, id: string) => (slash ? `</${kind}>` : `<${kind} id=${id}>`)),
  decode(reply) {
    const open: { kind: string; id: string }[] = [];
    return reply.replace(
      /<\s*([ab])\s+id\s*=\s*["']?([1-9]\d*)["']?\s*>|<\s*\/\s*([ab])\s*>/gi,
      (whole, openKind?: string, id?: string, closeKind?: string) => {
        if (openKind && id) {
          const kind = openKind.toLowerCase();
          open.push({ kind, id });
          return `<${kind}${id}>`;
        }
        const kind = (closeKind as string).toLowerCase();
        const at = open.findLastIndex((tag) => tag.kind === kind);
        // A closing tag with nothing to close stays as written; its brackets send the text again without tags.
        if (at < 0) return whole;
        const [tag] = open.splice(at, 1);
        return `</${kind}${tag?.id}>`;
      },
    );
  },
};

/** Numbered brackets with no kind: [1]…[/1]. A number the text didn't have reads as a link, which the check then turns down. */
export const bracketTags: TagFormat = {
  encode: (text) => text.replace(TAG, (_, slash: string, _kind: string, id: string) => `[${slash}${id}]`),
  decode: (reply, kinds) =>
    reply.replace(
      /\[\s*(\/?)\s*([1-9]\d*)\s*\]/g,
      (_, slash: string, id: string) => `<${slash}${kinds.get(Number(id)) ?? "a"}${id}>`,
    ),
};

/** Each tag number's kind in a text with Nook's tags. */
export const kindsOf = (text: string) =>
  new Map([...text.matchAll(TAG)].map(([, , kind, id]) => [Number(id), kind as TagKind]));
