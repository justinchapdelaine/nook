import type { Pacing, PipelineStats } from "./pipelines";

// Message contract between the benchmark page (or a content script) and an
// inference host. Both hosts, the service worker and the offscreen
// document's worker, serve the same requests over a runtime port named
// `host:<name>`.

export type HostName = "offscreen" | "sw";
export const portName = (host: HostName) => `host:${host}`;

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type GenerateRequest = {
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** Nucleus sampling; left out, the model's default. */
  topP?: number;
  /** Left out, none. */
  presencePenalty?: number;
  /** false inserts an empty think block so Qwen3 models answer directly. */
  enableThinking: boolean;
  /** JSON schema string for constrained output. */
  jsonSchema?: string;
};

/** The global the bench's WebLLM patch reads on each load (bench/wxt.config.ts, build/webllm-preload-all.ts). */
export const PRELOAD_FLAG = "__nookPreloadAllPrograms";

export type HostRequest =
  | { type: "status" }
  | { type: "gpu" }
  | { type: "checkLibs" }
  | { type: "cacheStatus" }
  /**
   * E10: `pacing` compiles this load's GPU programs one at a time (see lib/pipelines.ts); left out,
   * WebLLM compiles them all at once. `preloadAll` has the patched WebLLM compile every program
   * module's programs during the load, not only the first module's (see build/webllm-preload-all.ts).
   */
  | { type: "load"; modelId: string; contextWindowSize?: number; pacing?: Pacing; preloadAll?: boolean }
  | { type: "unload" }
  | { type: "deleteModel"; modelId: string }
  | { type: "generate"; request: GenerateRequest }
  /** E12: an embedding model, which has its own engine next to the chat model's (see lib/harrier.ts). */
  | { type: "embedderLoad"; build: HarrierBuild }
  | { type: "embed"; texts: string[] }
  /** Unloads it and deletes its stored copy. */
  | { type: "embedderUnload" };

/** One converted Harrier model, as models/harrier writes it next to the model files (build.json). */
export type HarrierBuild = {
  name: string;
  /** Also the folder it is packed in. */
  id: string;
  quantization: string;
  lib: string;
  needsF16: boolean;
  bytes: number;
  /** The model's first and last tokens. Its tokenizer adds them, but not through WebLLM. */
  wrap: [string, string];
};

export type HostStatus = {
  host: HostName;
  /** When this host's script started; a change means the host was restarted. */
  startedAt: number;
  loaded: { modelId: string; contextWindowSize: number } | null;
};

export type GpuInfo =
  | { available: false; error: string }
  | {
      available: true;
      vendor: string;
      architecture: string;
      device: string;
      description: string;
      isFallbackAdapter: boolean;
      features: string[];
      limits: Record<string, number>;
    };

export type LibCheck = {
  lib: string;
  bytes: number;
  fetchMs: number;
  compileMs: number;
  sha256Ok: boolean;
  error?: string;
};

export type GenerateResult = {
  /** GPU programs created during the reply (E10). */
  pipelines: PipelineStats;
  text: string;
  finishReason: string | null;
  promptTokens: number;
  completionTokens: number;
  prefillTokensPerS: number | null;
  decodeTokensPerS: number | null;
  ttftMs: number | null;
  totalMs: number;
};

/** One vector per text, in order. */
export type EmbedResult = { vectors: number[][]; tokens: number; ms: number };

export type HostResults = {
  status: HostStatus;
  gpu: GpuInfo;
  checkLibs: LibCheck[];
  cacheStatus: Record<string, boolean>;
  /** `unloadError`: the model loaded before failed to unload, so a fresh engine was used; it may still hold GPU memory. */
  load: {
    ms: number;
    unloadError?: string;
    /** When the load started and ended, in epoch ms, and the GPU programs it created (E10). */
    startedAt: number;
    endedAt: number;
    pipelines: PipelineStats;
  };
  unload: { ms: number };
  deleteModel: null;
  generate: GenerateResult;
  embedderLoad: { ms: number };
  embed: EmbedResult;
  embedderUnload: null;
};

export type RequestEnvelope = { id: number; request: HostRequest };
/** How often the host sends "alive" for each open request. */
export const HEARTBEAT_MS = 5_000;

export type ResponseEnvelope =
  | { id: number; kind: "result"; result: unknown }
  | { id: number; kind: "error"; error: string }
  | { id: number; kind: "progress"; text: string }
  /** Sent every few seconds while a request is queued or running, so the client can tell a quiet host from a dead one. */
  | { id: number; kind: "alive" };

/** Messages to the service worker that are not host requests. */
export type ControlMessage = { type: "offscreen:ensure" } | { type: "offscreen:close" } | { type: "offscreen:ready" };
export type OffscreenEnsureResult = { created: boolean; ms: number };
