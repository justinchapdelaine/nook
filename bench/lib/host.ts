// An inference host: one WebLLM engine serving HostRequests, one at a time.
// The same code runs in the service worker and in the offscreen document's
// dedicated worker, so the two hostings are compared like for like.
// State lives in module variables on purpose: losing it when the service
// worker stops is part of what experiment E1 measures.
import { deleteModelAllInfoInCache, hasModelInCache, MLCEngine } from "@mlc-ai/web-llm";
import { gpuInfo } from "./gpu";
import { appConfig, findModel, libUrl, MODELS } from "./models";
import type { PipelineStats } from "./pipelines";
import {
  compileAhead,
  epochNow,
  pipelineStats,
  releaseCompiledAhead,
  resetPipelines,
  savedPrograms,
  savePrograms,
  takeRecorded,
  watchPipelines,
} from "./pipelines";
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
import { HEARTBEAT_MS } from "./protocol";

const startedAt = Date.now();
const config = appConfig(self.location.origin);
watchPipelines();

export function createHost(host: HostName) {
  let engine: MLCEngine | undefined;
  let loaded: HostStatus["loaded"] = null;
  let onProgress: ((text: string) => void) | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * Unloads the model. WebLLM tries a failed unload again on its next reload, so after a
   * failure the engine is dropped and the next load starts a fresh one.
   */
  const unloadEngine = async () => {
    loaded = null;
    releaseCompiledAhead();
    try {
      await engine?.unload();
    } catch (error) {
      engine = undefined;
      throw error;
    }
  };

  const getEngine = () => {
    engine ??= new MLCEngine({ appConfig: config, initProgressCallback: (report) => onProgress?.(report.text) });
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
        const entries = await Promise.all(MODELS.map(async (m) => [m.id, await hasModelInCache(m.id, config)]));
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
        Object.assign(globalThis, { __nookPreloadAllPrograms: Boolean(request.preloadAll) });
        let pipelines: PipelineStats;
        try {
          await getEngine().reload(request.modelId, { context_window_size: contextWindowSize });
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
        let ahead: HostResults["load"]["ahead"];
        if (request.compileAhead) {
          const aheadStartedAt = epochNow();
          const programs = await savedPrograms(request.modelId);
          ahead = {
            saved: programs.length,
            ...(await compileAhead(programs)),
            startedAt: aheadStartedAt,
            endedAt: epochNow(),
          };
        }
        return {
          ms: performance.now() - start,
          unloadError,
          startedAt: loadStartedAt,
          endedAt: epochNow(),
          pipelines,
          ahead,
        } satisfies HostResults["load"];
      }
      case "unload": {
        const start = performance.now();
        await unloadEngine();
        return { ms: performance.now() - start };
      }
      case "deleteModel":
        await deleteModelAllInfoInCache(request.modelId, config);
        return null;
      case "generate": {
        if (!engine || !loaded) throw new Error("No model loaded");
        const { modelId } = loaded;
        takeRecorded(); // Only this reply's programs are saved.
        try {
          return await generate(engine, request.request, progress);
        } finally {
          // Programs the reply compiled with the synchronous call are saved, even when it fails part-way,
          // so E10 can compile them ahead after a browser restart.
          const programs = takeRecorded();
          if (programs.length) await savePrograms(modelId, programs).catch(() => {});
        }
      }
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
): Promise<GenerateResult> {
  const start = performance.now();
  resetPipelines();
  const chunks = await engine.chat.completions.create({
    messages: request.messages,
    max_tokens: request.maxTokens,
    temperature: request.temperature,
    stream: true,
    stream_options: { include_usage: true },
    extra_body: { enable_thinking: request.enableThinking },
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
  for (const model of MODELS) {
    const start = performance.now();
    try {
      const response = await fetch(libUrl(self.location.origin, model.lib));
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
