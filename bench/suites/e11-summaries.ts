// E11, summaries: Nook's own summarize() on the bench's three article
// screens, into English and into French and Japanese, for 2B and the
// candidate models. Records each summary with its time and Nook's checks,
// for reading side by side; summary quality has no score here.

import { findFamily } from "../../extension/core/models";
import type { Reply } from "../../extension/core/tasks/host";
import { pointStarts, type Summary, type SummaryKind, summarize } from "../../extension/core/tasks/summarize";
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

/** How far apart, in characters, the reply is checked as if it were still streaming. */
const STREAM_STEP = 8;

/**
 * Where Nook would have stopped a reply it checks as it streams: the first
 * stop `stopAt` finds in the reply's growing starts, or -1. A check of the
 * whole reply alone could miss a loop the model later left, or find a later
 * stop first.
 */
export function firstStop(reply: string, stopAt?: (reply: string) => number): number {
  if (!stopAt) return -1;
  for (let end = STREAM_STEP; end < reply.length + STREAM_STEP; end += STREAM_STEP) {
    const stop = stopAt(reply.slice(0, Math.min(end, reply.length)));
    if (stop >= 0) return stop;
  }
  return -1;
}

/**
 * Runs one summary through the offscreen host. Every request is sampled as
 * the model's maker recommends: summarize() adds Nook's own for a family
 * Nook ships, and a candidate's comes from bench/models.json.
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
    { kind: job.kind, family: model.family, to: job.to, title: job.title },
    (req, handlers) => ({
      result: (async (): Promise<Reply> => {
        const { temperature, topP, presencePenalty } = findFamily(model.family) ? req : { ...req, ...model.sampling };
        const reply = await ctx.offscreen.request(
          request(req.messages, req.maxTokens, { temperature, topP, presencePenalty }),
        );
        requests++;
        let { text, totalMs } = reply;
        let finishReason: Reply["finishReason"] = reply.finishReason === "length" ? "length" : "stop";
        const stop = firstStop(text, handlers.stopAt);
        if (stop >= 0) {
          // Nook stops streaming at the cutoff; time only the share of decoding it would have waited for.
          totalMs -= (totalMs - (reply.ttftMs ?? 0)) * (1 - stop / text.length);
          text = text.slice(0, stop);
          finishReason = "stopped";
          stopped++;
        }
        ms += totalMs;
        handlers.onReply?.(text);
        return { text, finishReason };
      })(),
      cancel: () => {},
    }),
  ).result;
  return {
    seconds: ms / 1000,
    requests,
    stopped,
    // The gist comes first without a bullet.
    bullets: pointStarts(summary.text).length,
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
