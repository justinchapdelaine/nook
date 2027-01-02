// The real engine: WebLLM, running in the offscreen document's worker. This
// file is the only code allowed to import WebLLM (enforced by Biome), so
// the runtime can be swapped without touching features.
import type { AppConfig, ChatOptions } from "@mlc-ai/web-llm";
import { hasModelInCache, MLCEngine, ModelType } from "@mlc-ai/web-llm";
import type { EmbedderBuild, ModelBuild } from "../models";
import { EMBEDDER, LANGUAGE_MODELS, libUrl } from "../models";
import type { Engine } from "./engine";
import { HostError } from "./engine";
import { explainLoadError } from "./load-errors";
import type { FinishReason } from "./protocol";
import { createThinkFilter } from "./think";

/** Where WebLLM keeps what it downloads: weights and tokenizers, and configs. Libraries come from the package. */
const WEBLLM_CACHES = ["webllm/model", "webllm/config"];

function appConfig(origin: string): AppConfig {
  const record = (build: ModelBuild | EmbedderBuild) => ({
    model: build.weights,
    model_id: build.id,
    model_lib: libUrl(origin, build.lib),
    vram_required_MB: build.vramMB,
    required_features: build.needsF16 ? ["shader-f16"] : undefined,
  });
  return {
    model_list: [
      ...LANGUAGE_MODELS.flatMap(({ builds, contextWindow }) =>
        builds.map((build: ModelBuild) => ({
          ...record(build),
          overrides: {
            ...("overrides" in build ? (build.overrides as ChatOptions) : {}),
            context_window_size: contextWindow,
          },
        })),
      ),
      ...EMBEDDER.builds.map((build) => ({ ...record(build), model_type: ModelType.embedding })),
    ],
  };
}

export function createEngine(): Engine {
  const config = appConfig(self.location.origin);
  const createLoader = () => {
    let onProgress: ((text: string, fraction: number) => void) | undefined;
    const engine = new MLCEngine({
      appConfig: config,
      initProgressCallback: (report) => onProgress?.(report.text, report.progress),
    });
    const load = async (id: string, progress: typeof onProgress) => {
      onProgress = progress;
      try {
        await engine.reload(id);
      } catch (error) {
        throw explainLoadError(error);
      } finally {
        onProgress = undefined;
      }
    };
    return { engine, load };
  };
  const { engine, load } = createLoader();
  // An engine of its own: loading a model in WebLLM unloads the others in the same engine.
  const embedder = createLoader();
  /** Whether the loaded model needs an empty think block to answer directly (see models/models.json). */
  let emptyThinkBlock = false;

  return {
    async hasF16() {
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) throw new HostError("no-webgpu", "WebGPU isn't available in this browser");
      return adapter.features.has("shader-f16");
    },
    isCached: (build) => hasModelInCache(build.id, config),
    load: (build, progress) => {
      const model = LANGUAGE_MODELS.find(({ builds }) => builds.some(({ id }) => id === build.id));
      emptyThinkBlock = model?.emptyThinkBlock === true;
      return load(build.id, progress);
    },
    unload: () => engine.unload(),
    loadEmbedder: (build, progress) => embedder.load(build.id, progress),
    unloadEmbedder: () => embedder.engine.unload(),
    // Not WebLLM's own delete: that one fetches a build's file list from the network when the build
    // was never downloaded, and leaves the list in the cache.
    async remove(build) {
      const weights = build.weights.replace(/\/?$/, "/");
      for (const name of WEBLLM_CACHES) {
        const cache = await caches.open(name);
        const files = (await cache.keys()).filter(({ url }) => url.startsWith(weights));
        await Promise.all(files.map((file) => cache.delete(file)));
      }
    },
    async generate(request, onDelta, signal) {
      const stop = () => void engine.interruptGenerate();
      signal.addEventListener("abort", stop, { once: true });
      try {
        const chunks = await engine.chat.completions.create({
          messages: request.messages,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          response_format: request.jsonSchema ? { type: "json_object", schema: request.jsonSchema } : undefined,
          stream: true,
          // Every task wants a direct answer; WebLLM then adds an empty think block, removed below.
          extra_body: emptyThinkBlock ? { enable_thinking: false } : undefined,
        });
        const filter = createThinkFilter();
        let finishReason: FinishReason = "stop";
        for await (const chunk of chunks) {
          // WebLLM clears its interrupt flag when a reply starts, so an abort from before then
          // (even before this call) is caught here, at the first chunk.
          if (signal.aborted) {
            void engine.interruptGenerate();
            finishReason = "abort";
            break;
          }
          const choice = chunk.choices[0];
          const text = choice?.delta?.content ? filter.push(choice.delta.content) : "";
          if (text) onDelta(text);
          // WebLLM's other reasons ("stop", "tool_calls") both mean the reply is done.
          if (choice?.finish_reason === "length" || choice?.finish_reason === "abort")
            finishReason = choice.finish_reason;
        }
        const rest = finishReason === "abort" ? "" : filter.flush();
        if (rest) onDelta(rest);
        return { finishReason };
      } finally {
        signal.removeEventListener("abort", stop);
      }
    },
    async embed(texts) {
      const [first, last] = EMBEDDER.wrap;
      const { data } = await embedder.engine.embeddings.create({ input: texts.map((text) => first + text + last) });
      const vectors = data.map((item) => item.embedding as number[]);
      // A GPU that fails part-way can answer with zeros or NaN instead of an error.
      if (!vectors.every((vector) => Math.hypot(...vector) > 0)) throw new Error("The embedding model gave no answer");
      return vectors;
    },
  };
}
