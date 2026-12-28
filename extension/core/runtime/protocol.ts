// Contract between clients (the setup and settings pages, the translator in a web page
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
  /** A model family from models/models.json, or the translator; the host loads it first if needed. */
  family: string;
  priority: Priority;
  messages: ChatMessage[];
  maxTokens: number;
  temperature: number;
  /** A JSON schema, as a string, that the reply must follow. */
  jsonSchema?: string;
}

export interface ModelStatus {
  family: string;
  /** The build this GPU would load. */
  build: string;
  downloaded: boolean;
  /** A download of this family is queued or running, perhaps for a page that has since closed. */
  downloading: boolean;
  /** It is on the GPU now, so its last load worked. */
  loaded: boolean;
}

export interface ModelsStatus {
  families: ModelStatus[];
  /** Whether the model that translates is downloaded. */
  translatorDownloaded: boolean;
  /** Whether the embedding model Group tabs needs is downloaded. */
  embedderDownloaded: boolean;
}

export type HostRequest =
  /** Download state of every model, for this GPU. */
  | { type: "models" }
  /**
   * Downloads whichever is missing of a family, the translator and the embedding model, which loads each
   * in turn. With nothing missing, it loads the translator and the family again, to show they work.
   * Only the setup and settings pages send this, after the user agreed.
   * A download keeps going when its page closes; asking again for the same family follows it.
   */
  | { type: "download"; family: string }
  /**
   * Removes every build of a family from the cache, unloading it first if loaded. The translator
   * and the embedding model go too when no other family is left.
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
  /** The model must be downloaded first, from the setup page. */
  | "not-downloaded"
  /** For an embedding: a download has the GPU until it ends, which can take many minutes. A reply waits for it instead (see "waiting"). */
  | "downloading"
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
  /** `model` is the one that failed to load, when the request loads more than one. */
  | { id: number; kind: "error"; error: string; code?: HostErrorCode; model?: string }
  /** Download or load progress, as text and a fraction from 0 to 1. */
  | { id: number; kind: "progress"; text: string; fraction: number }
  /** A reply waits for a download, which can take many minutes. Progress, to 1 at least, follows once it is over. */
  | { id: number; kind: "waiting" }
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
