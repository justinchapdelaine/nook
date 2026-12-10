// Offscreen document: the home of the engine worker. It relays client ports
// to the worker and closes itself, through the service worker, once nothing
// has needed the model for the idle time (from its URL, ?idleMinutes=10, or
// as changed since on the settings page), which frees GPU memory. With no
// model loaded (after Group tabs found none downloaded, or a settings page
// that only checked the models) it closes after a few seconds instead, as
// it holds nothing worth keeping. It reopens on the next request and
// reloads from cache.

import type { OffscreenMessage } from "../../core/runtime/protocol";
import { HOST_PORT } from "../../core/runtime/protocol";
import type { WorkerIn, WorkerOut } from "../../core/runtime/worker";
import { DEFAULT_IDLE_MINUTES } from "../../core/settings";

/**
 * How long the document stays open with no model loaded. Not 0: a client
 * lets go of its port between two requests (the settings page checks the
 * models, then downloads one), and closing in that gap would turn the
 * second request away.
 */
const EMPTY_IDLE_MS = 5_000;

let idleMs = Number(new URLSearchParams(location.search).get("idleMinutes") ?? DEFAULT_IDLE_MINUTES) * 60_000;

const worker = new Worker(new URL("../../core/runtime/worker.ts", import.meta.url), { type: "module" });
const ports = new Map<number, chrome.runtime.Port>();
let nextPortId = 1;
let busy = false;
let loaded = false;
let closing = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Idle means no client connected and no work queued or running (a download can outlive its settings page). */
function checkIdle(): void {
  clearTimeout(idleTimer);
  if (busy || ports.size > 0) return;
  const delay = loaded ? idleMs : Math.min(idleMs, EMPTY_IDLE_MS);
  idleTimer = setTimeout(() => {
    closing = true;
    // The service worker answers only when it couldn't close this document. Then, or when the
    // message fails, stop turning clients away and wait for the next idle period instead.
    const reopen = () => {
      closing = false;
      checkIdle();
    };
    chrome.runtime.sendMessage({ type: "offscreen:idle" } satisfies OffscreenMessage).then(reopen, reopen);
  }, delay);
}

worker.addEventListener("message", (event: MessageEvent<WorkerOut>) => {
  const data = event.data;
  if ("state" in data) {
    ({ busy, loaded } = data.state);
    checkIdle();
  } else {
    ports.get(data.portId)?.postMessage(data.message);
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== HOST_PORT) return;
  // Closing: turn the client away, so it opens a fresh document instead of waiting on this one.
  if (closing) return port.disconnect();
  const portId = nextPortId++;
  ports.set(portId, port);
  checkIdle();
  port.onDisconnect.addListener(() => {
    ports.delete(portId);
    worker.postMessage({ portId, disconnected: true } satisfies WorkerIn);
    checkIdle();
  });
  port.onMessage.addListener((message) => worker.postMessage({ portId, message } satisfies WorkerIn));
});

chrome.runtime.onMessage.addListener((message: OffscreenMessage) => {
  if (message?.type !== "offscreen:idle-minutes") return false;
  idleMs = message.minutes * 60_000;
  checkIdle();
  return false;
});

checkIdle();
chrome.runtime.sendMessage({ type: "offscreen:ready" } satisfies OffscreenMessage).catch(() => {});
