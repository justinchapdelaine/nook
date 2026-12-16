import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestEnvelope, ResponseEnvelope } from "./protocol";

// host.ts reads the extension origin when it loads, and builds WebLLM engines; both are faked here.
const engines = vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = { location: { origin: "chrome-extension://bench" } };
  return [] as { unloadFails: boolean; reloads: string[] }[];
});

vi.mock("@mlc-ai/web-llm", () => ({
  MLCEngine: class {
    state = { unloadFails: false, reloads: [] as string[] };
    constructor() {
      engines.push(this.state);
    }
    async unload() {
      if (this.state.unloadFails) throw new Error("GPU device lost");
    }
    async reload(modelId: string) {
      // As in WebLLM: a reload unloads first, so a failing unload fails it too.
      await this.unload();
      this.state.reloads.push(modelId);
    }
  },
  hasModelInCache: async () => false,
  deleteModelAllInfoInCache: async () => {},
}));

const { createHost } = await import("./host");
const { MODELS } = await import("./models");

/** Sends one request to a host and returns its final response. */
function send(host: ReturnType<typeof createHost>, request: RequestEnvelope["request"]) {
  return new Promise<ResponseEnvelope>((resolve) =>
    host.serve({ id: 1, request }, (response) => {
      if (response.kind === "result" || response.kind === "error") resolve(response);
    }),
  );
}

describe("the bench host after an unload fails", () => {
  const [first, second] = MODELS;

  beforeEach(() => {
    engines.length = 0;
  });

  it("reports a failed unload, then loads on a fresh engine", async () => {
    const host = createHost("offscreen");
    await send(host, { type: "load", modelId: first?.id ?? "" });
    (engines[0] as { unloadFails: boolean }).unloadFails = true;
    expect(await send(host, { type: "unload" })).toMatchObject({ kind: "error", error: "GPU device lost" });
    expect(await send(host, { type: "load", modelId: second?.id ?? "" })).toMatchObject({ kind: "result" });
    expect(engines).toHaveLength(2);
    expect(engines[1]?.reloads).toEqual([second?.id]);
  });

  it("loads the next model on a fresh engine when the one loaded won't unload", async () => {
    const host = createHost("offscreen");
    await send(host, { type: "load", modelId: first?.id ?? "" });
    (engines[0] as { unloadFails: boolean }).unloadFails = true;
    const reply = await send(host, { type: "load", modelId: second?.id ?? "" });
    expect(reply).toMatchObject({ kind: "result", result: { unloadError: "Error: GPU device lost" } });
    expect(engines[1]?.reloads).toEqual([second?.id]);
    expect(await send(host, { type: "status" })).toMatchObject({ result: { loaded: { modelId: second?.id } } });
  });
});
