// The models Nook ships, read from models/models.json. A model "family"
// (Qwen3.5-2B) is what the user picks, for summaries and naming tab groups;
// translation and comparing tabs have a model each that comes with it. The
// runtime loads a model's q4f16 build when the GPU has shader-f16 and its
// q4f32 build otherwise.
// Changing model is a change to that file, not to code.

import config from "../../models/models.json";
import type { ModelsStatus } from "./runtime/protocol";

export type ModelFamily = (typeof config.families)[number];
/** A build of a language model: a family's, or the translator's. */
export type ModelBuild = ModelFamily["builds"][number] | (typeof config.translator.builds)[number];
export type EmbedderBuild = (typeof config.embedder.builds)[number];

/** One context window for every task a family does; changing it means reloading the model. */
export const CONTEXT_WINDOW: number = config.contextWindow;

/** The families the user picks from, in the order the pages list them. Each has an id (which settings store), the model's own name (label), what the pages call it (name) and say about it (note), and its builds. */
export const FAMILIES: ModelFamily[] = config.families;

/**
 * The model that translates, and does nothing else. The user doesn't pick
 * it: it comes with the download of any family, and takes turns with it on
 * the GPU.
 */
export const TRANSLATOR = config.translator;

/** Every language model, with the context window it is loaded with and whether it needs an empty think block to answer directly. */
export const LANGUAGE_MODELS = [
  ...FAMILIES.map((family) => ({ ...family, contextWindow: CONTEXT_WINDOW, emptyThinkBlock: true })),
  TRANSLATOR,
];

/**
 * The model that turns a tab's title and address into numbers to compare, so
 * Group tabs can tell which tabs go together. The user doesn't pick it: it
 * comes with the download of any family.
 */
export const EMBEDDER = config.embedder;
/** The longest text to embed, in tokens: the engine puts the wrap tokens, one an entry, around it. */
export const EMBED_MAX_TOKENS = EMBEDDER.maxTokens - EMBEDDER.wrap.length;

/** Size of a model's files to download, in MB: its largest build, as a model is shown before the GPU is known. */
export const downloadOf = (family: { builds: { downloadMB: number }[] }) =>
  Math.max(...family.builds.map((b) => b.downloadMB));

/** The download of the models that come with every family, in MB, less what is already `here`. */
export const companionsMB = (here?: ModelsStatus) =>
  (here?.translatorDownloaded ? 0 : downloadOf(TRANSLATOR)) + (here?.embedderDownloaded ? 0 : downloadOf(EMBEDDER));

/** What picking a family would download, in MB: its own files and those of the models that come with it, less what is already `here`. */
export function missingMB(family: ModelFamily, here?: ModelsStatus): number {
  const downloaded = here?.families.some((each) => each.family === family.id && each.downloaded);
  return (downloaded ? 0 : downloadOf(family)) + companionsMB(here);
}

/** The model chosen until the user picks another. */
export const DEFAULT_FAMILY: string = config.defaultFamily;

export function findFamily(id: string): ModelFamily | undefined {
  return FAMILIES.find((f) => f.id === id);
}

/** The most GPU memory any build of the family needs, in MB. */
export const vramOf = (family: ModelFamily) => Math.max(...family.builds.map((b) => b.vramMB));

/**
 * The model to suggest when `id` runs out of GPU memory: of the models that
 * need less, the one needing most, so quality drops as little as it can.
 */
export function lighterFamily(id: string): ModelFamily | undefined {
  const family = findFamily(id);
  if (!family) return undefined;
  return FAMILIES.filter((f) => vramOf(f) < vramOf(family)).sort((a, b) => vramOf(b) - vramOf(a))[0];
}

/** The build to load on a GPU with or without shader-f16. */
export function pickBuild<B extends { needsF16: boolean }>(family: { id: string; builds: B[] }, hasF16: boolean): B {
  const build = family.builds.find((b) => b.needsF16 === hasF16) ?? family.builds.find((b) => !b.needsF16);
  if (!build) throw new Error(`${family.id} has no build for this GPU`);
  return build;
}

/** A size in MB as the user reads it: 1083 gives "1.1 GB". */
export const gigabytes = (mb: number) => `${(mb / 1000).toFixed(1)} GB`;

/** Where a packaged model library is served from, inside the extension. */
export const libUrl = (origin: string, lib: string) => `${origin}/model-libs/${lib}`;
