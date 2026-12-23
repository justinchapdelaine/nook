// The embedding models for E12: Microsoft's Harrier 0.6B and 270M, converted for WebLLM by
// models/harrier. Nothing hosts them, so their files are packed into the bench when they were built
// (see models/harrier/README.md) and loading them downloads nothing.
import type { AppConfig } from "@mlc-ai/web-llm";
import { MLCEngine, ModelType } from "@mlc-ai/web-llm";
import { harrierFolder } from "./harrier-builds";
import type { EmbedResult, HarrierBuild } from "./protocol";
import { PRELOAD_FLAG } from "./protocol";

/**
 * Empties the IndexedDB stores WebLLM (0.2.89) keeps model files in, which only Harrier uses here.
 * WebLLM's own delete leaves the list of weight files behind, and a later package's would be read by it.
 */
async function clearStoredFiles(): Promise<void> {
  for (const name of ["webllm/model", "webllm/config", "webllm/wasm"]) {
    await new Promise<void>((resolve, reject) => {
      const opening = indexedDB.open(name, 1);
      // As WebLLM creates it, in case this comes first.
      opening.onupgradeneeded = () => opening.result.createObjectStore("urls", { keyPath: "url" });
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result;
        const clearing = db.transaction("urls", "readwrite");
        clearing.objectStore("urls").clear();
        clearing.oncomplete = () => resolve();
        clearing.onabort = () => reject(clearing.error);
        db.close();
      };
    });
  }
}

export function createEmbedder(origin: string) {
  let engine: MLCEngine | undefined;
  let current: HarrierBuild | undefined;

  const appConfig = ({ id, lib, needsF16 }: HarrierBuild): AppConfig => ({
    // The Cache API refuses chrome-extension: addresses; IndexedDB takes them.
    cacheBackend: "indexeddb",
    model_list: [
      {
        model: `${origin}${harrierFolder(id)}`,
        model_id: id,
        model_lib: `${origin}${harrierFolder(id)}${lib}`,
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
    async load(build: HarrierBuild, onProgress: (text: string) => void): Promise<{ ms: number }> {
      await unload();
      // Files left by a run that was cut short would make this load look faster than a first one.
      if (!current) await clearStoredFiles();
      current = build;
      const start = performance.now();
      Object.assign(globalThis, { [PRELOAD_FLAG]: true });
      const next = new MLCEngine({
        appConfig: appConfig(build),
        initProgressCallback: (report) => onProgress(report.text),
      });
      try {
        await next.reload(build.id);
      } catch (error) {
        await next.unload().catch(() => {});
        throw error;
      }
      engine = next;
      return { ms: performance.now() - start };
    },
    async embed(texts: string[]): Promise<EmbedResult> {
      if (!engine || !current) throw new Error("Harrier isn't loaded");
      const [first, last] = current.wrap;
      const start = performance.now();
      const { data, usage } = await engine.embeddings.create({ input: texts.map((text) => first + text + last) });
      return {
        vectors: data.map((item) => item.embedding as number[]),
        tokens: usage.prompt_tokens,
        ms: performance.now() - start,
      };
    },
    /** Unloads the model and drops WebLLM's stored copy of it, so a later package's files are read afresh. */
    async unload(): Promise<void> {
      await unload();
      await clearStoredFiles();
      current = undefined;
    },
  };
}
