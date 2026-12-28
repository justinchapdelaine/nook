// An inference host: one WebLLM engine serving HostRequests, one at a time.
// The same code runs in the service worker and in the offscreen document's
// dedicated worker, so the two hostings are compared like for like.
// State lives in module variables on purpose: losing it when the service
// worker stops is part of what experiment E1 measures.
import { deleteModelAllInfoInCache, hasModelInCache, MLCEngine } from "@mlc-ai/web-llm";
import { gpuInfo } from "./gpu";
import { createEmbedder } from "./harrier";
import { appConfig, availableModels, clearUnpacked, findModel, libUrl } from "./models";
import type { PipelineStats } from "./pipelines";
import { epochNow, pipelineStats, resetPipelines, watchPipelines } from "./pipelines";
import { stripEmptyThinkBlock } from "./prompts";
import type {
  GenerateRequest,
  GenerateResult,
  HostName,
  HostRequest,
  HostResults,
  HostStatus,
  LibCheck,
  RequestEnvelope,
  ResponseEnvelope,
} from "./protocol";
import { HEARTBEAT_MS, PRELOAD_FLAG } from "./protocol";

const startedAt = Date.now();
const configFor = (modelId: string) => appConfig(self.location.origin, findModel(modelId));
watchPipelines();

export function createHost(host: HostName) {
  let engine: MLCEngine | undefined;
  let loaded: HostStatus["loaded"] = null;
  let onProgress: ((text: string) => void) | undefined;
  const embedder = createEmbedder(self.location.origin);
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * Unloads the model. WebLLM tries a failed unload again on its next reload, so after a
   * failure the engine is dropped and the next load starts a fresh one.
   */
  const unloadEngine = async () => {
    loaded = null;
    try {
      await engine?.unload();
    } catch (error) {
      engine = undefined;
      throw error;
    }
  };

  const getEngine = (modelId: string) => {
    engine ??= new MLCEngine({ initProgressCallback: (report) => onProgress?.(report.text) });
    engine.setAppConfig(configFor(modelId));
    return engine;
  };

  async function run(request: HostRequest, progress: (text: string) => void): Promise<unknown> {
    switch (request.type) {
      case "status":
        return { host, startedAt, loaded } satisfies HostStatus;
      case "gpu":
        return gpuInfo();
      case "checkLibs":
        return checkLibs();
      case "cacheStatus": {
        const models = await availableModels(self.location.origin);
        const entries = await Promise.all(
          models.map(async (m) => [m.id, await hasModelInCache(m.id, configFor(m.id))]),
        );
        return Object.fromEntries(entries);
      }
      case "load": {
        const start = performance.now();
        // A model that won't unload doesn't stop the load: a fresh engine takes over.
        const unloadError = loaded
          ? await unloadEngine().then(
              () => undefined,
              (error: unknown) => String(error),
            )
          : undefined;
        const contextWindowSize = request.contextWindowSize ?? findModel(request.modelId).overrides.context_window_size;
        onProgress = progress;
        // Timed and counted from here, so the unload above isn't part of it.
        const loadStartedAt = epochNow();
        resetPipelines(request.pacing);
        // Read by the patched WebLLM during reload (see build/webllm-preload-all.ts).
        Object.assign(globalThis, { [PRELOAD_FLAG]: Boolean(request.preloadAll) });
        let pipelines: PipelineStats;
        try {
          await getEngine(request.modelId).reload(request.modelId, { context_window_size: contextWindowSize });
        } catch (error) {
          // A failed load can leave the engine half loaded: free what it can, and start the next one fresh.
          await engine?.unload().catch(() => {});
          engine = undefined;
          // A model that wouldn't unload may be why this one didn't fit, so say so.
          throw unloadError ? new Error(`${error} (the model before failed to unload: ${unloadError})`) : error;
        } finally {
          onProgress = undefined;
          // Pacing applies to this load only.
          pipelines = pipelineStats();
          resetPipelines();
        }
        loaded = { modelId: request.modelId, contextWindowSize };
        return {
          ms: performance.now() - start,
          unloadError,
          startedAt: loadStartedAt,
          endedAt: epochNow(),
          pipelines,
        } satisfies HostResults["load"];
      }
      case "unload": {
        const start = performance.now();
        await unloadEngine();
        return { ms: performance.now() - start };
      }
      case "deleteModel":
        if (findModel(request.modelId).packed) await clearUnpacked();
        else await deleteModelAllInfoInCache(request.modelId, configFor(request.modelId));
        return null;
      case "generate":
        if (!engine || !loaded) throw new Error("No model loaded");
        return generate(engine, request.request, progress, findModel(loaded.modelId).emptyThinkBlock !== false);
      case "embedderLoad":
        return embedder.load(request.build, progress);
      case "embed":
        return embedder.embed(request.texts);
      case "embedderUnload":
        await embedder.unload();
        return null;
    }
  }

  /** Serves one request envelope; requests run one at a time, in order. */
  function serve(envelope: RequestEnvelope, send: (response: ResponseEnvelope) => void): void {
    const { id, request } = envelope;
    const heartbeat = setInterval(() => send({ id, kind: "alive" }), HEARTBEAT_MS);
    const task = queue.then(() => run(request, (text) => send({ id, kind: "progress", text })));
    queue = task.catch(() => {});
    task
      .finally(() => clearInterval(heartbeat))
      .then(
        (result) => send({ id, kind: "result", result }),
        (error: unknown) => send({ id, kind: "error", error: error instanceof Error ? error.message : String(error) }),
      );
  }

  return { serve };
}

async function generate(
  engine: MLCEngine,
  request: GenerateRequest,
  progress: (text: string) => void,
  /** Whether the model takes WebLLM's empty think block, Qwen's way of turning thinking off (bench/models.json). */
  thinkTags: boolean,
): Promise<GenerateResult> {
  const start = performance.now();
  resetPipelines();
  const chunks = await engine.chat.completions.create({
    messages: request.messages,
    max_tokens: request.maxTokens,
    temperature: request.temperature,
    stream: true,
    stream_options: { include_usage: true },
    // A model without think tags answers directly anyway; leaving the switch out keeps them out of its prompt.
    extra_body: { enable_thinking: thinkTags ? request.enableThinking : undefined },
    response_format: request.jsonSchema ? { type: "json_object", schema: request.jsonSchema } : undefined,
  });
  let text = "";
  let ttftMs: number | null = null;
  let finishReason: string | null = null;
  let usage: { prompt_tokens: number; completion_tokens: number; extra?: Record<string, number> } | undefined;
  let lastProgress = start;
  for await (const chunk of chunks) {
    const choice = chunk.choices[0];
    if (choice?.delta?.content) {
      ttftMs ??= performance.now() - start;
      text += choice.delta.content;
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk.usage) usage = chunk.usage as unknown as typeof usage;
    // Regular messages also keep a service worker host awake during long replies.
    if (performance.now() - lastProgress > 1000) {
      lastProgress = performance.now();
      progress(`${text.length} characters`);
    }
  }
  return {
    // With thinking off, WebLLM puts an empty think block in front of the reply and
    // returns it as part of the text. Remove it so only the answer is checked and scored.
    text: request.enableThinking ? text : stripEmptyThinkBlock(text),
    finishReason,
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
    prefillTokensPerS: usage?.extra?.prefill_tokens_per_s ?? null,
    decodeTokensPerS: usage?.extra?.decode_tokens_per_s ?? null,
    ttftMs,
    totalMs: performance.now() - start,
    pipelines: pipelineStats(),
  };
}

/** Fetches and compiles each packaged model library, checking its hash. */
async function checkLibs(): Promise<LibCheck[]> {
  const results: LibCheck[] = [];
  for (const model of await availableModels(self.location.origin)) {
    const start = performance.now();
    try {
      const response = await fetch(libUrl(self.location.origin, model));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      const fetchMs = performance.now() - start;
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
      const compileStart = performance.now();
      await WebAssembly.compile(bytes);
      results.push({
        lib: model.lib,
        bytes: bytes.byteLength,
        fetchMs,
        compileMs: performance.now() - compileStart,
        sha256Ok: hex === model.sha256,
      });
    } catch (error) {
      results.push({ lib: model.lib, bytes: 0, fetchMs: 0, compileMs: 0, sha256Ok: false, error: String(error) });
    }
  }
  return results;
}
