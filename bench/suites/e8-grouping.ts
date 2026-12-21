// E8, tab grouping quality: the shipped grouping prompt and a few variants,
// on five made-up windows with an answer key, several runs each. Scores how
// closely the groups match the key, how many replies check out, how alike
// the runs are, how groups are named, and time per reply.
import shared from "../../models/models.json";
import { WINDOWS } from "../lib/fixtures";
import { scoreVariant, VARIANTS } from "../lib/grouping-quality";
import type { RunContext } from "./context";
import { preferredVariant, request, usable, withCandidates, withModel } from "./context";

export async function runGroupingQuality(ctx: RunContext) {
  const runs = Number(ctx.options.e8Runs ?? 3);
  const families = withCandidates(ctx, "e8Candidates", [
    "Qwen3.5-2B",
    ...(ctx.options.e8Small ? ["Qwen3.5-0.8B"] : []),
  ]);
  const results: Record<string, unknown> = {};
  for (const family of families) {
    const model = usable(ctx, preferredVariant(ctx, family), family);
    if (!model) continue;
    const client = ctx.offscreen;
    // Kept outside withModel, so a failure partway keeps the variants already scored.
    const variants: Record<string, unknown> = {};
    // One model failing (for example running out of GPU memory) shouldn't lose the others' results.
    try {
      const run = await withModel(
        ctx,
        client,
        model,
        async () => {
          for (const variant of VARIANTS) {
            const scored = await scoreVariant(
              variant,
              runs,
              async ({ messages, jsonSchema, maxTokens }) =>
                client.request(request(messages, maxTokens, { jsonSchema })),
              (message) => ctx.status(`${model.label}: ${message}`),
            );
            const { f1, valid } = scored.summary;
            ctx.log(`${model.label} ${variant.id}: pair F1 ${f1?.toFixed(2) ?? "n/a"}, ${valid} replies checked out.`);
            variants[variant.id] = scored;
          }
        },
        // The window Nook loads every model with.
        shared.contextWindow,
      );
      results[model.id] = { loadMs: run.loadMs, vramGB: run.vramGB, variants };
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
      results[model.id] = { error: String(error), variants };
    }
  }
  return {
    runs,
    temperature: 0,
    order: "run 1 in the fixture's tab order, later runs in a fixed shuffle",
    windows: Object.fromEntries(WINDOWS.map((w) => [w.id, w.tabs.length])),
    models: results,
  };
}
