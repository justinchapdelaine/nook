// The embedding model for E12: Microsoft's Harrier 0.6B, converted for WebLLM by bench/harrier.
// Nothing hosts it, so its files are packed into the bench when they were built (see
// bench/harrier/README.md) and loading it downloads nothing.
import type { AppConfig } from "@mlc-ai/web-llm";
import { deleteModelAllInfoInCache, MLCEngine, ModelType } from "@mlc-ai/web-llm";
import type { EmbedResult } from "./protocol";
import { PRELOAD_FLAG } from "./protocol";

const FOLDER = "/harrier/resolve/main/"; // WebLLM looks for model files under resolve/<version>/.
const MODEL_ID = "harrier-oss-v1-0.6b";
// Harrier's answer is read from this closing token. Its tokenizer adds it, but not through WebLLM.
const END_OF_TEXT = "<|endoftext|>";

/** Written next to the model files by the conversion. */
export type HarrierBuild = { quantization: string; lib: string; needsF16: boolean; bytes: number };

/** What the package holds, or null for a bench built without the model. */
export async function harrierBuild(): Promise<HarrierBuild | null> {
  try {
    const response = await fetch(`${FOLDER}build.json`);
    return response.ok ? await response.json() : null;
  } catch {
    // A missing file in an extension package fails the fetch instead of answering 404.
    return null;
  }
}

export function createEmbedder(origin: string) {
  let engine: MLCEngine | undefined;

  const appConfig = ({ lib, needsF16 }: HarrierBuild): AppConfig => ({
    // The Cache API refuses chrome-extension: addresses; IndexedDB takes them.
    cacheBackend: "indexeddb",
    model_list: [
      {
        model: `${origin}${FOLDER}`,
        model_id: MODEL_ID,
        model_lib: `${origin}${FOLDER}${lib}`,
        model_type: ModelType.embedding,
        required_features: needsF16 ? ["shader-f16"] : undefined,
      },
    ],
  });

  const unload = async () => {
    const loaded = engine;
    engine = undefined;
    await loaded?.unload();
  };

  return {
    async load(onProgress: (text: string) => void): Promise<{ ms: number }> {
      const build = await harrierBuild();
      if (!build) throw new Error("This bench package was built without the Harrier model");
      await unload();
      const start = performance.now();
      Object.assign(globalThis, { [PRELOAD_FLAG]: true });
      const next = new MLCEngine({
        appConfig: appConfig(build),
        initProgressCallback: (report) => onProgress(report.text),
      });
      try {
        await next.reload(MODEL_ID);
      } catch (error) {
        await next.unload().catch(() => {});
        throw error;
      }
      engine = next;
      return { ms: performance.now() - start };
    },
    async embed(texts: string[]): Promise<EmbedResult> {
      if (!engine) throw new Error("Harrier isn't loaded");
      const start = performance.now();
      const { data, usage } = await engine.embeddings.create({ input: texts.map((text) => text + END_OF_TEXT) });
      return {
        vectors: data.map((item) => item.embedding as number[]),
        tokens: usage.prompt_tokens,
        ms: performance.now() - start,
      };
    },
    /** Unloads the model. `forget` also drops WebLLM's stored copy, so a later package's files are read afresh. */
    async unload(forget: boolean): Promise<void> {
      await unload();
      const build = forget && (await harrierBuild());
      if (build) await deleteModelAllInfoInCache(MODEL_ID, appConfig(build));
    },
  };
}
