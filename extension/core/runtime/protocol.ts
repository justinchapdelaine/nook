// Contract between clients (the settings page, the translator in a web page
// and the service worker; see client.ts) and the inference host in the
// offscreen document's worker. Clients connect a runtime port named
// HOST_PORT; only the offscreen document listens for it, so when the
// document closes every client's port disconnects.

export const HOST_PORT = "nook:host";

/** How often the host sends "alive" for each open request. */
export const HEARTBEAT_MS = 5_000;
/** A client gives up on a request after hearing nothing for this long. */
export const SILENCE_LIMIT_MS = 60_000;

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/**
 * What the user is waiting on goes first. A "user" request cancels a running
 * "background" request, which is put back in the queue and starts again.
 */
export type Priority = "user" | "background";

export interface GenerateRequest {
  /** A model family from models/models.json; the host loads it first if needed. */
  family: string;
  priority: Priority;
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** Nucleus sampling: only the likeliest tokens up to this share of probability. Left out, the model's default. */
  topP?: number;
  /** Makes a token already in the reply less likely, so it says something new. Left out, none. */
  presencePenalty?: number;
  /** A JSON schema, as a string, that the reply must follow. */
  jsonSchema?: string;
}

export interface ModelStatus {
  family: string;
  /** The build this GPU would load. */
  build: string;
  downloaded: boolean;
  /** A download of this family is queued or running, perhaps for a settings page that has since closed. */
  downloading: boolean;
}

export interface ModelsStatus {
  families: ModelStatus[];
  /** Whether the embedding model Group tabs needs is downloaded. */
  embedderDownloaded: boolean;
}

export type HostRequest =
  /** Download state of every model, for this GPU. */
  | { type: "models" }
  /**
   * Downloads whichever of a family and the embedding model is missing, and loads the family, unless
   * the embedding model was all there was to fetch. Only the settings page sends this, after the user agreed.
   * A download keeps going when its page closes; asking again for the same family follows it.
   */
  | { type: "download"; family: string }
  /**
   * Removes every build of a family from the cache, unloading it first if loaded. The embedding
   * model goes too when no other family is left, since Group tabs needs both.
   */
  | { type: "delete"; family: string }
  | { type: "generate"; request: GenerateRequest }
  /** Turns each text into a vector, with the embedding model: each at most EMBED_MAX_TOKENS long. For what the user is waiting on. */
  | { type: "embed"; texts: string[] };

/** Why a reply ended: it was done, it reached the token limit, or it was stopped. */
export type FinishReason = "stop" | "length" | "abort";

export interface HostResults {
  models: ModelsStatus;
  download: null;
  delete: null;
  /** The reply itself arrives as deltas. */
  generate: { finishReason: FinishReason };
  /** One vector per text, in order. */
  embed: number[][];
}

/** Error codes a client can act on; any other failure has only a message. */
export type HostErrorCode =
  /** The model must be downloaded first, from the settings page. */
  | "not-downloaded"
  /** This browser or GPU has no WebGPU. */
  | "no-webgpu"
  /** The GPU device was lost while loading the model, most likely for lack of memory. */
  | "gpu-memory"
  /** The disk has too little free space for the model's files. */
  | "no-space"
  /** The model's files couldn't be downloaded, because the network failed. */
  | "network"
  /** The client cancelled the request. */
  | "cancelled";

export type ClientMessage = { id: number; request: HostRequest } | { id: number; cancel: true };

export type HostMessage =
  | { id: number; kind: "result"; result: unknown }
  | { id: number; kind: "error"; error: string; code?: HostErrorCode }
  /** Download or load progress, as text and a fraction from 0 to 1. */
  | { id: number; kind: "progress"; text: string; fraction: number }
  /** Generated text so far is extended by `text`. */
  | { id: number; kind: "delta"; text: string }
  /** The request was put back in the queue to make way for user work; text so far is discarded. */
  | { id: number; kind: "restart" }
  /** Sent every HEARTBEAT_MS while a request is queued or running. */
  | { id: number; kind: "alive" };

/** Messages to the service worker about the offscreen document. */
export type OffscreenMessage =
  /** Opens the offscreen document if needed; replies once it listens for ports. */
  | { type: "offscreen:ensure" }
  /** From the offscreen document: it is ready for ports. */
  | { type: "offscreen:ready" }
  /** From the offscreen document: it has been idle long enough to close. Answered only if closing failed. */
  | { type: "offscreen:idle" }
  /** From the settings page: the idle time changed, so an open document uses it at once. */
  | { type: "offscreen:idle-minutes"; minutes: number };

export type EnsureResult = { ok: true } | { ok: false; error: string };
