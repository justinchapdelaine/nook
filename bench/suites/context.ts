// What every experiment gets from the page: hosts, logging, prompts for
// manual readings, and the models available to it.
import type { HostClient } from "../lib/client";
import type { GroupingRequest } from "../lib/grouping-quality";
import type { BenchModel } from "../lib/models";
import { candidates, MODELS } from "../lib/models";
import type { GenerateRequest, GenerateResult } from "../lib/protocol";

export type RunContext = {
  offscreen: HostClient;
  sw: HostClient;
  /** Whether the GPU supports shader-f16, so q4f16 models can run. */
  shaderF16: boolean;
  /** Model ids whose weights are already downloaded. */
  cached: Set<string>;
  log: (message: string) => void;
  /** Logs a problem that doesn't stop the run and lists it in the experiment's results, under `warnings`. */
  warn: (message: string) => void;
  /** Shows progress text for the current step without adding to the log. */
  status: (message: string) => void;
  /** Asks for the GPU memory in use, in GB. Null if skipped or turned off. */
  askVram: (moment: string) => Promise<number | null>;
  /** Shows manual instructions; resolves true when done, false if skipped. */
  askStep: (instructions: string) => Promise<boolean>;
  sleep: (ms: number, label: string) => Promise<void>;
  options: Record<string, string | boolean>;
};

/** The variant of a model family this GPU should use: q4f16 when supported, else q4f32. */
export function preferredVariant(ctx: RunContext, family: string): BenchModel | undefined {
  const variants = MODELS.filter((m) => m.family === family && (ctx.shaderF16 || !m.needsF16));
  return variants.find((m) => m.needsF16) ?? variants[0];
}

/**
 * `families`, plus the candidate models (bench/models.json) when the experiment's `option` toggle is on.
 * `translation` says the experiment only translates, so models that do nothing else can run too.
 */
export const withCandidates = (ctx: RunContext, option: string, families: string[], translation = false) =>
  ctx.options[option] ? [...families, ...candidates(translation)] : families;

/** Returns the model if downloaded; otherwise logs why it is skipped. */
export function usable(ctx: RunContext, model: BenchModel | undefined, family: string): BenchModel | undefined {
  if (!model) {
    ctx.log(`Skipping ${family}: no variant runs on this GPU.`);
    return undefined;
  }
  if (!ctx.cached.has(model.id)) {
    ctx.log(`Skipping ${model.label}: not downloaded.`);
    return undefined;
  }
  return model;
}

export function request(
  messages: GenerateRequest["messages"],
  maxTokens: number,
  extra: Partial<GenerateRequest> = {},
): { type: "generate"; request: GenerateRequest } {
  return { type: "generate", request: { messages, maxTokens, temperature: 0, enableThinking: false, ...extra } };
}

/** Sends grouping requests (E8 and E12) to the model loaded in `client`. */
export const groupingGenerator =
  (client: HostClient) =>
  ({ messages, jsonSchema, maxTokens }: GroupingRequest): Promise<GenerateResult> =>
    client.request(request(messages, maxTokens, { jsonSchema }));

export { mean, median } from "../lib/stats";

export const clip = (text: string, length = 300) => (text.length > length ? `${text.slice(0, length)}…` : text);

export const speed = (r: GenerateResult) => ({
  promptTokens: r.promptTokens,
  completionTokens: r.completionTokens,
  prefillTokS: r.prefillTokensPerS,
  decodeTokS: r.decodeTokensPerS,
  ttftMs: r.ttftMs,
  totalMs: r.totalMs,
});

/** Loads a model in a host, reports load time and GPU memory, runs `body`, then unloads. */
export async function withModel<T>(
  ctx: RunContext,
  client: HostClient,
  model: BenchModel,
  body: () => Promise<T>,
  contextWindowSize?: number,
): Promise<{ loadMs: number; vramGB: number | null; result: T }> {
  ctx.log(`Loading ${model.label} in the ${client.host} host…`);
  const { ms, unloadError } = await client.request({ type: "load", modelId: model.id, contextWindowSize }, ctx.status);
  if (unloadError)
    ctx.warn(`The model before ${model.label} failed to unload (${unloadError}); its GPU memory may still be in use.`);
  ctx.log(`Loaded in ${(ms / 1000).toFixed(1)} s.`);
  const vramGB = await ctx.askVram(
    `${model.label} loaded${contextWindowSize ? ` at ${contextWindowSize} context` : ""}`,
  );
  try {
    return { loadMs: ms, vramGB, result: await body() };
  } finally {
    // A failed unload must not replace the results (or the error) of the run.
    await unload(ctx, client, model);
  }
}

/** Unloads the host's model. A failure is a warning, not an error: the next load starts a fresh engine. */
export async function unload(ctx: RunContext, client: HostClient, model: BenchModel): Promise<void> {
  try {
    await client.request({ type: "unload" });
  } catch (error) {
    ctx.warn(`Unloading ${model.label} failed (${error}); its GPU memory may still be in use.`);
  }
}
