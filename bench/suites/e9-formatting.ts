// E9, inline formatting through translation: sentences with a link and bold
// text are laid out as a paragraph, collected by Nook's own block code, sent
// with tags as Nook sends them, and scored for each wording of the prompt's
// tag rule (see lib/formatting-quality.ts).

import { translated } from "../../extension/core/tasks/language";
import { parseTags, type TagNode, type TagTree } from "../../extension/core/tasks/tags";
import { collectBlocks, sourceOf } from "../../extension/features/translate/blocks";
import shared from "../../models/models.json";
import type { Lang } from "../lib/fixtures";
import { markSentence, SENTENCES } from "../lib/fixtures";
import type { FormattingItem } from "../lib/formatting-quality";
import { MAIN_VARIANTS, type Send, scoreFormatting } from "../lib/formatting-quality";
import { renderTagged } from "../lib/markers";
import { TRANSLATOR_FAMILY } from "../lib/models";
import { oneTextEach } from "../lib/own-prompts";
import type { RunContext } from "./context";
import { preferredVariant, request, usable, withCandidates, withModel } from "./context";

/** Target languages, as the bench's fixtures name them and as Nook does. */
const TARGETS: [Lang, string][] = [
  ["fra", "fr"],
  ["deu", "de"],
  ["spa", "es"],
  ["jpn", "ja"],
  ["zho", "zh"],
];

/** Lays out a tagged sentence as a paragraph: <a…> as a link, <b…> as bold. Text goes in as text nodes. */
function paragraph(tree: TagTree | TagNode, into: Element): void {
  for (const child of tree.children) {
    if (typeof child === "string") {
      into.append(child);
      continue;
    }
    const element = document.createElement(child.kind === "a" ? "a" : "b");
    if (child.kind === "a") element.setAttribute("href", "#");
    paragraph(child, element);
    into.append(element);
  }
}

/** The fixture sentences as Nook collects them from a page (each target's reference is added later). */
function items(): Omit<FormattingItem, "reference">[] {
  const holder = document.createElement("div");
  document.body.append(holder);
  try {
    return SENTENCES.map((sentence, i) => {
      const marked = markSentence(sentence.text.eng, i);
      const tree = parseTags(renderTagged(marked, "xml"));
      if ("problem" in tree) throw new Error(`Fixture ${i} has bad tags: ${tree.problem}`);
      const p = document.createElement("p");
      paragraph(tree, p);
      holder.replaceChildren(p);
      const [block] = collectBlocks(p);
      if (!block?.format) throw new Error(`Fixture ${i} has no formatting once collected`);
      return { source: sourceOf(block), plain: block.text };
    });
  } finally {
    holder.remove();
  }
}

export async function runFormatting(ctx: RunContext) {
  // Collected up front, so a fixture Nook would collect differently stops the run before any model loads.
  const fixtures = items();
  const families = withCandidates(ctx, "e9Candidates", [
    TRANSLATOR_FAMILY,
    "Qwen3.5-2B",
    ...(ctx.options.e9Small ? ["Qwen3.5-0.8B"] : []),
  ]);
  const wordings = ctx.options.e9Wordings ? undefined : MAIN_VARIANTS;
  const results: Record<string, unknown> = {};
  for (const family of families) {
    const model = usable(ctx, preferredVariant(ctx, family), family);
    if (!model) continue;
    const client = ctx.offscreen;
    const send: Send = async ({ messages, maxTokens, jsonSchema }) =>
      client.request(request(messages, maxTokens, jsonSchema ? { jsonSchema } : {}));
    // Nook's translation model has its own prompt, so it only gets the shipped rule and tags: the other wordings are for the chat models' prompt.
    const variants = model.translationOnly ? (["shipped"] as const) : wordings;
    const languages: Record<string, unknown> = {};
    try {
      const run = await withModel(
        ctx,
        client,
        model,
        async () => {
          for (const [lang, code] of TARGETS) {
            const scored = await scoreFormatting(
              fixtures.map((item, i) => ({ ...item, reference: SENTENCES[i]?.text[lang] ?? "" })),
              "en",
              code,
              model.translationOnly ? oneTextEach(send, "en", code) : send,
              (message) => ctx.status(`${model.label}: ${message}`),
              (translation, text) => translated(translation, text, "en", code),
              variants,
            );
            for (const [name, v] of Object.entries(scored.variants)) {
              ctx.log(
                `${model.label} to ${code}, ${name}: ${v.kept} of ${scored.count} kept their tags, ${v.repaired} repaired, ${v.retried} sent again, ${v.untranslatedTags} of ${v.tagsChecked} tags left untranslated; ${v.restore.tagsBack} of ${v.restore.tagsLost} lost tags put back.`,
              );
            }
            languages[code] = scored;
          }
        },
        model.translationOnly ? undefined : shared.contextWindow,
      );
      results[model.id] = { loadMs: run.loadMs, vramGB: run.vramGB, languages };
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
      results[model.id] = { error: String(error), languages };
    }
  }
  return { sentences: fixtures.length, example: fixtures[3]?.source, temperature: 0, models: results };
}
