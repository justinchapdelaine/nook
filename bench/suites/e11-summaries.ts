// E11, summaries: Nook's own summarize() on the bench's three article
// screens, into English and into French and Japanese, for 2B and the
// candidate models. Records each summary with its time and Nook's checks,
// for reading side by side; summary quality has no score here.
import type { Reply } from "../../extension/core/tasks/host";
import { type Summary, type SummaryKind, summarize } from "../../extension/core/tasks/summarize";
import shared from "../../models/models.json";
import { SCREENS } from "../lib/fixtures";
import type { BenchModel } from "../lib/models";
import type { RunContext } from "./context";
import { preferredVariant, request, usable, withCandidates, withModel } from "./context";

type Job = { name: string; kind: SummaryKind; to: string; text: string; title?: string };

const [first, second] = SCREENS;
const JOBS: Job[] = [
  ...SCREENS.map((s, i) => ({
    name: `page ${i + 1} to en`,
    kind: "page" as const,
    to: "en",
    text: s.paragraphs.join("\n\n"),
    title: s.title,
  })),
  ...["fr", "ja"].map((to) => ({
    name: `page 1 to ${to}`,
    kind: "page" as const,
    to,
    text: first?.paragraphs.join("\n\n") ?? "",
    title: first?.title,
  })),
  { name: "selection to en", kind: "selection", to: "en", text: second?.paragraphs.slice(0, 2).join("\n\n") ?? "" },
];

/** Lines of a summary that start with a bullet; the first line is the gist. */
const bullets = (text: string) => text.split("\n").filter((line) => line.startsWith("• ")).length;

/**
 * Runs one summary through the offscreen host. Every request is sampled as
 * the model's maker recommends (bench/models.json, or Nook's own for Qwen).
 * The bench host replies whole rather than streaming, so a reply is cut where
 * Nook would have stopped it once it is back, which gives the same text, and
 * its time counts only the share of decoding before the cut.
 */
async function summaryOf(ctx: RunContext, model: BenchModel, job: Job) {
  let ms = 0;
  let requests = 0;
  /** Replies Nook would have stopped early: past the fifth bullet, or repeating. */
  let stopped = 0;
  const summary: Summary = await summarize(
    job.text,
    // Nook's settings name a family; a candidate's isn't in Nook's list, and its sampling comes from the bench's.
    { kind: job.kind, family: model.family, to: job.to, title: job.title },
    (req, handlers) => ({
      result: (async (): Promise<Reply> => {
        const sampling = model.sampling ?? { temperature: req.temperature, topP: req.topP };
        const reply = await ctx.offscreen.request(
          request(req.messages, req.maxTokens, {
            temperature: sampling.temperature,
            topP: sampling.topP,
            presencePenalty: model.sampling ? model.sampling.presencePenalty : req.presencePenalty,
          }),
        );
        requests++;
        const stop = handlers.stopAt?.(reply.text) ?? -1;
        // Nook stops streaming at the cutoff; time only the share of the reply it would have waited for.
        const decodeMs = reply.totalMs - (reply.ttftMs ?? 0);
        ms += stop >= 0 ? reply.totalMs - decodeMs * (1 - stop / reply.text.length) : reply.totalMs;
        stopped += stop >= 0 ? 1 : 0;
        const text = stop >= 0 ? reply.text.slice(0, stop) : reply.text;
        handlers.onReply?.(text);
        return { text, finishReason: stop >= 0 ? "stopped" : reply.finishReason === "length" ? "length" : "stop" };
      })(),
      cancel: () => {},
    }),
  ).result;
  return {
    seconds: ms / 1000,
    requests,
    stopped,
    bullets: bullets(summary.text),
    unsure: summary.unsure ?? false,
    cut: summary.cut ?? false,
    text: summary.text,
  };
}

export async function runSummaries(ctx: RunContext) {
  const families = withCandidates(ctx, "e11Candidates", ["Qwen3.5-2B"]);
  const results: Record<string, unknown> = {};
  for (const family of families) {
    const model = usable(ctx, preferredVariant(ctx, family), family);
    if (!model) continue;
    // Kept outside withModel, so a failure partway keeps the summaries already made.
    const summaries: Record<string, unknown> = {};
    try {
      const run = await withModel(
        ctx,
        ctx.offscreen,
        model,
        async () => {
          for (const job of JOBS) {
            ctx.status(`${model.label}: ${job.name}`);
            const result = await summaryOf(ctx, model, job);
            ctx.log(
              `${model.label} ${job.name}: ${result.seconds.toFixed(1)} s, ${result.bullets} bullets${result.unsure ? ", unsure" : ""}.`,
            );
            summaries[job.name] = result;
          }
        },
        shared.contextWindow,
      );
      results[model.id] = { loadMs: run.loadMs, vramGB: run.vramGB, sampling: model.sampling, summaries };
    } catch (error) {
      ctx.log(`${model.label} failed: ${error}`);
      results[model.id] = { error: String(error), summaries };
    }
  }
  return { jobs: JOBS.map((j) => j.name), models: results };
}
