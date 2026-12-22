// The embedding models for E12: Microsoft's Harrier 0.6B and 270M, converted for WebLLM by
// bench/harrier. Nothing hosts them, so their files are packed into the bench when they were built
// (see bench/harrier/README.md) and loading them downloads nothing.
import type { AppConfig } from "@mlc-ai/web-llm";
import { deleteModelAllInfoInCache, MLCEngine, ModelType } from "@mlc-ai/web-llm";
import type { EmbedResult, HarrierBuild } from "./protocol";
import { PRELOAD_FLAG } from "./protocol";

const IDS = ["harrier-0.6b", "harrier-270m"];
const folder = (id: string) => `/harrier/${id}/resolve/main/`; // WebLLM looks for model files under resolve/<version>/.

/** The Harrier models in this package, none for a bench built without them. */
export async function harrierBuilds(): Promise<HarrierBuild[]> {
  const builds: HarrierBuild[] = [];
  for (const id of IDS) {
    try {
      const response = await fetch(`${folder(id)}build.json`);
      if (response.ok) builds.push(await response.json());
    } catch {
      // A missing file in an extension package fails the fetch instead of answering 404.
    }
  }
  return builds;
}

export function createEmbedder(origin: string) {
  let engine: MLCEngine | undefined;
  let current: HarrierBuild | undefined;

  const appConfig = ({ id, lib, needsF16 }: HarrierBuild): AppConfig => ({
    // The Cache API refuses chrome-extension: addresses; IndexedDB takes them.
    cacheBackend: "indexeddb",
    model_list: [
      {
        model: `${origin}${folder(id)}`,
        model_id: id,
        model_lib: `${origin}${folder(id)}${lib}`,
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
    /** Unloads the model. `forget` also drops WebLLM's stored copy, so a later package's files are read afresh. */
    async unload(forget: boolean): Promise<void> {
      await unload();
      if (forget && current) await deleteModelAllInfoInCache(current.id, appConfig(current));
    },
  };
}
