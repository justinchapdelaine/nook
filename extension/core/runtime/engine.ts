// The contract between the host and an inference engine. webllm.ts is the
// real one; the end-to-end tests build with a scripted fake in its place
// (tests/e2e/fake-engine.ts), so feature tests run fast and need no model.
import type { EmbedderBuild, ModelBuild } from "../models";
import type { FinishReason, GenerateRequest, HostErrorCode } from "./protocol";

/** A request as the engine gets it: the host has already picked the build and the order. */
type EngineRequest = Omit<GenerateRequest, "family" | "priority">;

export interface Engine {
  /** Whether the GPU has shader-f16. Throws HostError "no-webgpu" when there is no usable GPU. */
  hasF16(): Promise<boolean>;
  isCached(build: ModelBuild | EmbedderBuild): Promise<boolean>;
  /**
   * Loads a build, downloading its weights first if they aren't cached.
   * Replaces any loaded build. A failure the user can act on throws HostError
   * "gpu-memory" (the GPU was lost while loading), "no-space" (the cache is
   * full) or "network" (the files couldn't be fetched).
   */
  load(build: ModelBuild, onProgress: (text: string, fraction: number) => void): Promise<void>;
  unload(): Promise<void>;
  /** Loads the embedding model beside the loaded build, which stays loaded. Downloads and fails as load() does. */
  loadEmbedder(build: EmbedderBuild, onProgress: (text: string, fraction: number) => void): Promise<void>;
  unloadEmbedder(): Promise<void>;
  /** Deletes a build's weights and config from the cache. */
  remove(build: ModelBuild | EmbedderBuild): Promise<void>;
  /**
   * Streams a reply from the loaded build through `onDelta`, as answer text
   * only (no reasoning block). Aborting `signal`, before or during the call, stops the reply early.
   */
  generate(
    request: EngineRequest,
    onDelta: (text: string) => void,
    signal: AbortSignal,
  ): Promise<{ finishReason: FinishReason }>;
  /** One vector per text from the loaded embedding model; the closer two point, the more alike the texts. */
  embed(texts: readonly string[]): Promise<number[][]>;
}

/** A failure the client can act on, by its code. */
export class HostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    message: string,
    /** The model that failed to load, when a request loads more than one. */
    readonly model?: string,
  ) {
    super(message);
    this.name = "HostError";
  }
}
