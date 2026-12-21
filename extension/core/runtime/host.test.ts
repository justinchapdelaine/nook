import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "./engine";
import { HostError } from "./engine";
import type { HostState } from "./host";
import { createHost } from "./host";
import type { GenerateRequest, HostMessage } from "./protocol";

/** An engine with nothing cached until loaded, whose replies stream one word every 5 ms until aborted. */
function fakeEngine(words = ["un", "deux", "trois"]): Engine & { loads: string[] } {
  const cached = new Set<string>();
  const loads: string[] = [];
  return {
    loads,
    hasF16: async () => true,
    isCached: async (build) => cached.has(build.id),
    load: async (build, onProgress) => {
      loads.push(build.id);
      cached.add(build.id);
      onProgress("done", 1);
    },
    unload: async () => {},
    remove: async (build) => void cached.delete(build.id),
    generate: async (_request, onDelta, signal) => {
      for (const word of words) {
        if (signal.aborted) return { finishReason: "abort" };
        onDelta(`${word} `);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return { finishReason: "stop" };
    },
  };
}

const generate = (priority: GenerateRequest["priority"]): GenerateRequest => ({
  family: "Qwen3.5-2B",
  priority,
  messages: [{ role: "user", content: "hi" }],
  maxTokens: 10,
  temperature: 0,
});

/** Sends one request and collects what comes back until its result or error. */
function call(
  host: ReturnType<typeof createHost>,
  portId: number,
  id: number,
  request: Parameters<typeof host.receive>[1],
) {
  const messages: HostMessage[] = [];
  const done = new Promise<HostMessage[]>((resolve) => {
    host.receive(portId, request, (message) => {
      messages.push(message);
      if (message.kind === "result" || message.kind === "error") resolve(messages);
    });
  });
  return { id, done };
}

describe("host", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("won't download a model to translate", async () => {
    const host = createHost(fakeEngine(), () => {});
    const { done } = call(host, 1, 1, { id: 1, request: { type: "generate", request: generate("user") } });
    expect((await done).at(-1)).toMatchObject({ kind: "error", code: "not-downloaded" });
  });

  it("passes on a load failure the user can act on", async () => {
    const engine = fakeEngine();
    engine.load = async () => {
      throw new HostError("gpu-memory", "The WebGPU device was lost");
    };
    const host = createHost(engine, () => {});
    const { done } = call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } });
    expect((await done).at(-1)).toMatchObject({ kind: "error", code: "gpu-memory" });
  });

  it("won't start a download the disk has no room for", async () => {
    vi.stubGlobal("navigator", { storage: { estimate: async () => ({ quota: 600_000_000, usage: 100_000_000 }) } });
    const engine = fakeEngine();
    const host = createHost(engine, () => {});
    const { done } = call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } });
    expect((await done).at(-1)).toMatchObject({
      kind: "error",
      code: "no-space",
      error: "the model needs 1.1 GB and 0.5 GB is free",
    });
    expect(engine.loads).toEqual([]);
  });

  it("downloads the GPU's build, then streams a reply", async () => {
    const engine = fakeEngine();
    const host = createHost(engine, () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    expect(engine.loads).toEqual(["Qwen3.5-2B-q4f16_1-MLC"]);
    const messages = await call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("user") } }).done;
    expect(messages.filter((m) => m.kind === "delta").map((m) => (m as { text: string }).text)).toEqual([
      "un ",
      "deux ",
      "trois ",
    ]);
    expect(messages.at(-1)).toMatchObject({ kind: "result", result: { finishReason: "stop" } });
  });

  it("restarts background work that user work interrupted", async () => {
    const host = createHost(fakeEngine(), () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    const background = call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("background") } });
    await new Promise((resolve) => setTimeout(resolve, 2));
    await call(host, 2, 1, { id: 1, request: { type: "generate", request: generate("user") } }).done;
    const messages = await background.done;
    const restart = messages.findIndex((m) => m.kind === "restart");
    expect(restart).toBeGreaterThan(0);
    // After the restart marker, the whole reply streams again from the start.
    const after = messages.slice(restart).filter((m) => m.kind === "delta");
    expect(after.map((m) => (m as { text: string }).text).join("")).toBe("un deux trois ");
    expect(messages.at(-1)).toMatchObject({ kind: "result", result: { finishReason: "stop" } });
  });

  it("reports the models' status without waiting behind a reply", async () => {
    const host = createHost(fakeEngine(), () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    let replied = false;
    const reply = call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("user") } });
    void reply.done.then(() => {
      replied = true;
    });
    const status = await call(host, 2, 1, { id: 1, request: { type: "models" } }).done;
    expect(status.at(-1)).toMatchObject({ kind: "result" });
    expect(replied).toBe(false);
    await reply.done;
  });

  it("keeps a download going when its port closes, and lets another client follow it", async () => {
    const engine = fakeEngine();
    let finish!: () => void;
    engine.load = async (build, onProgress) => {
      engine.loads.push(build.id);
      onProgress("half", 0.5);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    const host = createHost(engine, () => {});
    const first = call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.disconnected(1);
    expect((await first.done).at(-1)).toMatchObject({ kind: "error", code: "cancelled" });
    const status = await call(host, 2, 1, { id: 1, request: { type: "models" } }).done;
    expect(status.at(-1)).toMatchObject({
      result: expect.arrayContaining([
        { family: "Qwen3.5-2B", build: expect.any(String), downloaded: false, downloading: true },
      ]),
    });
    const second = call(host, 2, 2, { id: 2, request: { type: "download", family: "Qwen3.5-2B" } });
    finish();
    expect((await second.done).at(-1)).toMatchObject({ kind: "result" });
    expect(engine.loads).toEqual(["Qwen3.5-2B-q4f16_1-MLC"]);
  });

  it("cancels a closed port's work", async () => {
    const host = createHost(fakeEngine(), () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    const pending = call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("user") } });
    host.disconnected(1);
    expect((await pending.done).at(-1)).toMatchObject({ kind: "error", code: "cancelled" });
  });

  it("doesn't start a reply cancelled while the model loaded", async () => {
    const engine = fakeEngine();
    let generated = 0;
    const generate0 = engine.generate;
    engine.generate = (...args) => {
      generated++;
      return generate0(...args);
    };
    const host = createHost(engine, () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    await call(host, 1, 2, { id: 2, request: { type: "download", family: "Qwen3.5-0.8B" } }).done;
    // 2B is cached but not loaded, so this request loads it first; cancel it meanwhile.
    const pending = call(host, 1, 3, { id: 3, request: { type: "generate", request: generate("user") } });
    host.receive(1, { id: 3, cancel: true }, () => {});
    expect((await pending.done).at(-1)).toMatchObject({ kind: "error", code: "cancelled" });
    expect(generated).toBe(0);
  });

  it("loads the model again after a failed reply", async () => {
    const engine = fakeEngine();
    const host = createHost(engine, () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    const generate0 = engine.generate;
    engine.generate = async () => {
      engine.generate = generate0;
      throw new Error("Device lost");
    };
    const failed = await call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("user") } }).done;
    expect(failed.at(-1)).toMatchObject({ kind: "error", error: "Device lost" });
    await call(host, 1, 3, { id: 3, request: { type: "generate", request: generate("user") } }).done;
    expect(engine.loads).toEqual(["Qwen3.5-2B-q4f16_1-MLC", "Qwen3.5-2B-q4f16_1-MLC"]);
  });

  it("answers a malformed request with an error, and stops its heartbeat", async () => {
    vi.useFakeTimers();
    try {
      const host = createHost(fakeEngine(), () => {});
      const messages: HostMessage[] = [];
      // A generate request without its body, as a client from another version might send.
      const malformed = { id: 1, request: { type: "generate" } } as unknown as Parameters<typeof host.receive>[1];
      host.receive(1, malformed, (message) => messages.push(message));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(messages).toEqual([expect.objectContaining({ kind: "error" })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells whether a model is loaded, for the document's idle time", async () => {
    const states: HostState[] = [];
    const host = createHost(fakeEngine(), (state) => states.push(state));
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    expect(states.at(-1)).toEqual({ busy: false, loaded: true });
    await call(host, 1, 2, { id: 2, request: { type: "delete", family: "Qwen3.5-2B" } }).done;
    expect(states.at(-1)).toEqual({ busy: false, loaded: false });
  });
});
