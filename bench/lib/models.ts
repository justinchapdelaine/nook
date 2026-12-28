// The bench loads the models Nook ships (models/models.json) plus its own
// extras (bench/models.json), and turns them into WebLLM's AppConfig. Model
// libraries are served from the extension package.
import type { AppConfig, ChatOptions } from "@mlc-ai/web-llm";
import shared from "../../models/models.json";
import extra from "../models.json";

type Family = (typeof shared.families)[number] | (typeof extra.families)[number];
type Build = Family["builds"][number];

/** A build, with the id of its family and the fields only some builds and families have (see bench/models.json). */
export type BenchModel = Build & {
  family: string;
  manifest?: string;
  bufferBytes?: number;
  emptyThinkBlock?: boolean;
  /** Only translates, with one text per request and its maker's own prompt (see own-prompts.ts). */
  translationOnly?: boolean;
  /** Hosted nowhere: `weights` is a folder in the package, holding the library too, when it was built with one. */
  packed?: boolean;
};

export const MODELS: BenchModel[] = [...shared.families, ...extra.families].flatMap((family: Family) =>
  family.builds.map((build) => ({
    ...build,
    family: family.id,
    emptyThinkBlock: "emptyThinkBlock" in family ? family.emptyThinkBlock : undefined,
    translationOnly: "translationOnly" in family && family.translationOnly,
    packed: "packed" in family && family.packed,
  })),
);

/**
 * Families a few experiments can also run, to compare them with the ones Nook ships (bench/models.json).
 * A model that only translates is listed for the translation experiments alone.
 */
export const candidates = (translation: boolean): string[] =>
  extra.families.flatMap((family) =>
    "candidate" in family && family.candidate && (translation || !("translationOnly" in family)) ? [family.id] : [],
  );

export function findModel(id: string): BenchModel {
  const model = MODELS.find((m) => m.id === id);
  if (!model) throw new Error(`Unknown model ${id}`);
  return model;
}

const weightsUrl = (origin: string, model: BenchModel) => (model.packed ? origin + model.weights : model.weights);

/** `origin` is the extension origin, `self.location.origin` in any extension context. */
export const libUrl = (origin: string, model: BenchModel) =>
  model.packed ? weightsUrl(origin, model) + model.lib : `${origin}/model-libs/${model.lib}`;

/** The models this package can run: all but the packed ones it was built without. */
export async function availableModels(origin: string): Promise<BenchModel[]> {
  const available = await Promise.all(
    MODELS.map(async (m) => {
      if (!m.packed) return true;
      try {
        return (await fetch(`${weightsUrl(origin, m)}mlc-chat-config.json`)).ok;
      } catch {
        // A missing file in an extension package fails the fetch instead of answering 404.
        return false;
      }
    }),
  );
  return MODELS.filter((_, i) => available[i]);
}

/**
 * Empties the folder WebLLM (0.2.89) unpacks models into, which only packed ones use. Its own delete leaves the
 * list of weight files behind, and a later package's files would be read by it.
 */
export async function clearUnpacked(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry("tvmjs-opfs-store", { recursive: true });
  } catch (error) {
    // Nothing was unpacked.
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
}

/** WebLLM's settings for loading, finding or deleting `model`. */
export function appConfig(origin: string, model: BenchModel): AppConfig {
  return {
    // The Cache API refuses chrome-extension: addresses, and Harrier's loads clear IndexedDB (see harrier.ts).
    cacheBackend: model.packed ? "opfs" : "cache",
    model_list: [
      {
        model: weightsUrl(origin, model),
        model_id: model.id,
        model_lib: libUrl(origin, model),
        model_manifest: model.manifest,
        buffer_size_required_bytes: model.bufferBytes,
        vram_required_MB: model.vramMB,
        required_features: model.needsF16 ? ["shader-f16"] : undefined,
        overrides: model.overrides as ChatOptions,
      },
    ],
  };
}
