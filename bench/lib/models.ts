// The bench loads the models Nook ships (models/models.json) plus its own
// extras (bench/models.json), and turns them into WebLLM's AppConfig. Model
// libraries are served from the extension package.
import type { AppConfig, ChatOptions } from "@mlc-ai/web-llm";
import shared from "../../models/models.json";
import extra from "../models.json";

type Family = (typeof shared.families)[number] | (typeof extra.families)[number];
type Build = Family["builds"][number];
type Sampling = { temperature: number; topP?: number; presencePenalty?: number };

/** A build, with the id of its family and the fields only some builds and families have (see bench/models.json). */
export type BenchModel = Build & {
  family: string;
  /** The maker's recommended sampling, where the family gives one. */
  sampling?: Sampling;
  manifest?: string;
  bufferBytes?: number;
  emptyThinkBlock?: boolean;
};

export const MODELS: BenchModel[] = [...shared.families, ...extra.families].flatMap((family: Family) =>
  family.builds.map((build) => ({
    ...build,
    family: family.id,
    sampling: "sampling" in family ? (family.sampling as Sampling) : undefined,
    emptyThinkBlock: "emptyThinkBlock" in family ? family.emptyThinkBlock : undefined,
  })),
);

/** Families a few experiments can also run, to compare them with the ones Nook ships (bench/models.json). */
export const CANDIDATES: string[] = extra.families.flatMap((family) =>
  "candidate" in family && family.candidate ? [family.id] : [],
);

export function findModel(id: string): BenchModel {
  const model = MODELS.find((m) => m.id === id);
  if (!model) throw new Error(`Unknown model ${id}`);
  return model;
}

export const libUrl = (origin: string, lib: string) => `${origin}/model-libs/${lib}`;

/** `origin` is the extension origin, `self.location.origin` in any extension context. */
export function appConfig(origin: string): AppConfig {
  return {
    model_list: MODELS.map((m) => ({
      model: m.weights,
      model_id: m.id,
      model_lib: libUrl(origin, m.lib),
      model_manifest: m.manifest,
      buffer_size_required_bytes: m.bufferBytes,
      vram_required_MB: m.vramMB,
      required_features: m.needsF16 ? ["shader-f16"] : undefined,
      overrides: m.overrides as ChatOptions,
    })),
  };
}
