import { afterEach, describe, expect, it, vi } from "vitest";
import { EMBEDDER, TRANSLATOR } from "../models";
import type { Engine } from "./engine";
import { HostError } from "./engine";
import type { HostState } from "./host";
import { createHost } from "./host";
import type { GenerateRequest, HostMessage, HostRequest, ModelsStatus } from "./protocol";

/**
 * An engine with nothing cached until loaded, whose replies stream one word every 5 ms until
 * aborted. `loads` lists the builds loaded, `embedder` the embedding model's loads and unloads.
 */
function fakeEngine(words = ["un", "deux", "trois"]): Engine & { loads: string[]; embedder: string[] } {
  const cached = new Set<string>();
  const loads: string[] = [];
  const embedder: string[] = [];
  return {
    loads,
    embedder,
    hasF16: async () => true,
    isCached: async (build) => cached.has(build.id),
    load: async (build, onProgress) => {
      loads.push(build.id);
      cached.add(build.id);
      onProgress("done", 1);
    },
    unload: async () => {},
    loadEmbedder: async (build, onProgress) => {
      embedder.push("load");
      cached.add(build.id);
      onProgress("done", 1);
    },
    unloadEmbedder: async () => void embedder.push("unload"),
    embed: async (texts) => texts.map((text) => [text.length]),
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

/** What a family's download loads on a GPU with shader-f16, in order: the translator, then the family. */
const LOADED = ["Hy-MT3-1.8B-q4f16_1-MLC", "Qwen3.5-2B-q4f16_1-MLC"];

const generate = (priority: GenerateRequest["priority"], family = "Qwen3.5-2B"): GenerateRequest => ({
  family,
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

  it("says when replies wait for a download, those already under way included, then gives them", async () => {
    const engine = fakeEngine();
    const host = createHost(engine, () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    const { promise, resolve } = Promise.withResolvers<void>();
    const load = engine.load;
    engine.load = async (build, onProgress) => {
      if (build.id.startsWith("Qwen3.5-4B")) await promise;
      return load(build, onProgress);
    };
    // One is stopped part-way for the download, one was in the queue, and one comes after it.
    const running = call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("background") } });
    const queued = call(host, 1, 3, { id: 3, request: { type: "generate", request: generate("background") } });
    await new Promise((done) => setTimeout(done, 7));
    const download = call(host, 2, 4, { id: 4, request: { type: "download", family: "Qwen3.5-4B" } });
    const later = call(host, 3, 5, { id: 5, request: { type: "generate", request: generate("user") } });
    const embed = call(host, 3, 6, { id: 6, request: { type: "embed", texts: ["a"] } });
    // Group tabs can go on without its vectors, so it doesn't wait.
    expect((await embed.done).at(-1)).toMatchObject({ kind: "error", code: "downloading" });
    await new Promise((done) => setTimeout(done, 20));
    resolve();
    await download.done;
    for (const { done } of [running, queued, later]) {
      const messages = await done;
      const kinds = messages.map((message) => message.kind);
      expect(kinds.filter((kind) => kind === "waiting")).toHaveLength(1);
      // Told that the wait is over before the reply.
      expect(messages[kinds.indexOf("waiting") + 1]).toMatchObject({ kind: "progress", fraction: 1 });
      expect(messages.at(-1)).toMatchObject({ kind: "result", result: { finishReason: "stop" } });
    }
  });

  it("tells replies that waited for a download why it failed", async () => {
    const engine = fakeEngine();
    engine.load = async (build) => {
      if (build.id.startsWith("Qwen")) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        throw new HostError("network", "Failed to fetch");
      }
      throw new HostError("no-space", "The disk is full");
    };
    const host = createHost(engine, () => {});
    const download = call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } });
    const waited = call(host, 2, 2, { id: 2, request: { type: "generate", request: generate("user") } });
    // Long enough for the translator's part to have failed, with the family's still under way.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const translation = call(host, 2, 4, {
      id: 4,
      request: { type: "generate", request: generate("user", TRANSLATOR.id) },
    });
    for (const { done } of [download, waited])
      expect((await done).at(-1)).toMatchObject({ kind: "error", code: "network" });
    // Each hears about its own model.
    expect((await translation.done).at(-1)).toMatchObject({ kind: "error", code: "no-space" });
    // An older failure isn't why a later request finds no model, even one that waits for another download.
    engine.load = async () => {};
    const other = call(host, 1, 5, { id: 5, request: { type: "download", family: "Qwen3.5-0.8B" } });
    const after = call(host, 2, 3, { id: 3, request: { type: "generate", request: generate("user") } });
    expect((await other.done).at(-1)).toMatchObject({ kind: "result" });
    expect((await after.done).at(-1)).toMatchObject({ kind: "error", code: "not-downloaded" });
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
      error: "the model needs 2.3 GB and 0.5 GB is free",
    });
    expect(engine.loads).toEqual([]);
  });

  it("downloads the GPU's builds, then streams a reply", async () => {
    const engine = fakeEngine();
    const host = createHost(engine, () => {});
    await call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } }).done;
    expect(engine.loads).toEqual(LOADED);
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
    const { promise: finished, resolve: finish } = Promise.withResolvers<void>();
    engine.load = async (build, onProgress) => {
      engine.loads.push(build.id);
      onProgress("half", 0.5);
      await finished;
    };
    const host = createHost(engine, () => {});
    const first = call(host, 1, 1, { id: 1, request: { type: "download", family: "Qwen3.5-2B" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.disconnected(1);
    expect((await first.done).at(-1)).toMatchObject({ kind: "error", code: "cancelled" });
    const status = await call(host, 2, 1, { id: 1, request: { type: "models" } }).done;
    expect(status.at(-1)).toMatchObject({
      result: {
        families: expect.arrayContaining([
          expect.objectContaining({ family: "Qwen3.5-2B", downloaded: false, downloading: true }),
        ]),
      },
    });
    const second = call(host, 2, 2, { id: 2, request: { type: "download", family: "Qwen3.5-2B" } });
    finish();
    expect((await second.done).at(-1)).toMatchObject({ kind: "result" });
    expect(engine.loads).toEqual(LOADED);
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
    expect(engine.loads).toEqual([...LOADED, "Qwen3.5-2B-q4f16_1-MLC"]);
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

  describe("the embedding model", () => {
    const download = (host: ReturnType<typeof createHost>, id: number, family = "Qwen3.5-2B") =>
      call(host, 1, id, { id, request: { type: "download", family } }).done;
    const embed = (host: ReturnType<typeof createHost>, id: number) =>
      call(host, 1, id, { id, request: { type: "embed", texts: ["a", "bcd"] } }).done;
    const downloaded = async (host: ReturnType<typeof createHost>, id: number) => {
      const reply = (await call(host, 1, id, { id, request: { type: "models" } }).done).at(-1);
      return (reply as { result: ModelsStatus }).result.embedderDownloaded;
    };

    it("won't be downloaded to group tabs", async () => {
      const engine = fakeEngine();
      const messages = await embed(
        createHost(engine, () => {}),
        1,
      );
      expect(messages.at(-1)).toMatchObject({ kind: "error", code: "not-downloaded" });
      expect(engine.embedder).toEqual([]);
    });

    it("comes with a family's download, whose progress covers every model", async () => {
      const engine = fakeEngine();
      const host = createHost(engine, () => {});
      expect(await downloaded(host, 1)).toBe(false);
      const progress = (await download(host, 2)).flatMap((m) => (m.kind === "progress" ? [m.fraction] : []));
      expect(progress).toEqual([expect.closeTo(185 / 2286), expect.closeTo(1203 / 2286), 1]);
      expect(await downloaded(host, 3)).toBe(true);
      // Another family needs only its own files.
      await download(host, 4, "Qwen3.5-0.8B");
      expect(engine.embedder.filter((event) => event === "load")).toHaveLength(1);
    });

    it("doesn't keep the family from downloading when its own download fails", async () => {
      const engine = fakeEngine();
      engine.loadEmbedder = async () => {
        throw new HostError("network", "Failed to fetch");
      };
      const host = createHost(engine, () => {});
      expect((await download(host, 1)).at(-1)).toMatchObject({ kind: "error", code: "network" });
      expect(engine.loads).toEqual(LOADED);
      const reply = await call(host, 1, 2, { id: 2, request: { type: "generate", request: generate("user") } }).done;
      expect(reply.at(-1)).toMatchObject({ kind: "result" });
    });

    it("makes way while a family loads, then loads beside it and stays", async () => {
      const engine = fakeEngine();
      const host = createHost(engine, () => {});
      await download(host, 1);
      expect(engine.embedder).toEqual(["load", "unload"]);
      expect((await embed(host, 2)).at(-1)).toMatchObject({ kind: "result", result: [[1], [3]] });
      await embed(host, 3);
      expect(engine.embedder).toEqual(["load", "unload", "load"]);
      // The family is still there, so a reply doesn't load it again.
      await call(host, 1, 4, { id: 4, request: { type: "generate", request: generate("user") } }).done;
      expect(engine.loads).toEqual(LOADED);
    });

    it("is fetched alone when only it is missing, without loading the family", async () => {
      const engine = fakeEngine();
      await download(
        createHost(engine, () => {}),
        1,
      );
      for (const build of EMBEDDER.builds) await engine.remove(build);
      engine.loads.length = 0;
      // A new host, as after a restart: nothing is loaded.
      const host = createHost(engine, () => {});
      const progress = (await download(host, 2)).flatMap((m) => (m.kind === "progress" ? [m.fraction] : []));
      expect(progress).toEqual([1]);
      expect(engine.loads).toEqual([]);
      expect(await downloaded(host, 3)).toBe(true);
      // With nothing missing, asking again loads the language models.
      await download(host, 4);
      expect(engine.loads).toEqual(LOADED);
    });

    it("is loaded afresh once when it fails after an earlier use, and the family with it", async () => {
      const engine = fakeEngine();
      const host = createHost(engine, () => {});
      await download(host, 1);
      const answers = engine.embed;
      const failOnce = () => {
        engine.embed = async () => {
          engine.embed = answers;
          throw new Error("Device lost");
        };
      };
      failOnce();
      // Just loaded, so loading it again wouldn't help.
      expect((await embed(host, 2)).at(-1)).toMatchObject({ kind: "error", error: "Device lost" });
      expect(engine.embedder).toEqual(["load", "unload", "load", "unload"]);
      expect((await embed(host, 3)).at(-1)).toMatchObject({ kind: "result" });
      failOnce();
      engine.embedder.length = 0;
      const unload = vi.spyOn(engine, "unload");
      expect((await embed(host, 4)).at(-1)).toMatchObject({ kind: "result" });
      expect(engine.embedder).toEqual(["unload", "load"]);
      expect(unload).toHaveBeenCalledOnce();
      await call(host, 1, 5, { id: 5, request: { type: "generate", request: generate("user") } }).done;
      expect(engine.loads).toEqual([...LOADED, LOADED[1]]);
    });

    it.each([new HostError("gpu-memory", "The WebGPU device was lost"), new Error("Object has already been disposed")])(
      "takes turns with the family on a GPU that can't hold both (%s)",
      async (failure) => {
        const engine = fakeEngine();
        const host = createHost(engine, () => {});
        await download(host, 1);
        const inTurn = engine.loadEmbedder;
        let familyLoaded = true;
        engine.unload = async () => {
          familyLoaded = false;
        };
        engine.loadEmbedder = async (build, onProgress) => {
          if (familyLoaded) throw failure;
          await inTurn(build, onProgress);
        };
        expect((await embed(host, 2)).at(-1)).toMatchObject({ kind: "result" });
        engine.embedder.length = 0;
        const reply = await call(host, 1, 3, { id: 3, request: { type: "generate", request: generate("user") } }).done;
        expect(reply.at(-1)).toMatchObject({ kind: "result" });
        expect(engine.embedder).toEqual(["unload"]);
        expect(engine.loads).toEqual([...LOADED, LOADED[1]]);
      },
    );

    it("doesn't stop a family from loading when it can't be unloaded", async () => {
      const engine = fakeEngine();
      engine.unloadEmbedder = () => Promise.reject(new Error("Device lost"));
      const host = createHost(engine, () => {});
      expect((await download(host, 1)).at(-1)).toMatchObject({ kind: "result" });
    });

    it("is deleted with the last family", async () => {
      const host = createHost(fakeEngine(), () => {});
      await download(host, 1);
      await download(host, 2, "Qwen3.5-0.8B");
      await call(host, 1, 3, { id: 3, request: { type: "delete", family: "Qwen3.5-2B" } }).done;
      expect(await downloaded(host, 4)).toBe(true);
      await call(host, 1, 5, { id: 5, request: { type: "delete", family: "Qwen3.5-0.8B" } }).done;
      expect(await downloaded(host, 6)).toBe(false);
    });
  });

  describe("the translator", () => {
    const send = (host: ReturnType<typeof createHost>, id: number, request: HostRequest) =>
      call(host, 1, id, { id, request }).done;
    const translate: HostRequest = { type: "generate", request: generate("user", TRANSLATOR.id) };
    const downloaded = async (host: ReturnType<typeof createHost>, id: number) =>
      ((await send(host, id, { type: "models" })).at(-1) as { result: ModelsStatus }).result.translatorDownloaded;

    it("comes with a family's download, and takes turns with it", async () => {
      const engine = fakeEngine();
      const host = createHost(engine, () => {});
      expect((await send(host, 1, translate)).at(-1)).toMatchObject({
        code: "not-downloaded",
        error: "Hy-MT3 1.8B isn't downloaded yet",
      });
      expect(await downloaded(host, 2)).toBe(false);
      await send(host, 3, { type: "download", family: "Qwen3.5-2B" });
      expect(await downloaded(host, 4)).toBe(true);
      expect((await send(host, 5, translate)).at(-1)).toMatchObject({ kind: "result" });
      await send(host, 6, translate);
      await send(host, 7, { type: "generate", request: generate("user") });
      expect(engine.loads).toEqual([...LOADED, ...LOADED]);
    });

    it("is fetched alone for a family downloaded before Nook had it", async () => {
      const engine = fakeEngine();
      await send(
        createHost(engine, () => {}),
        1,
        { type: "download", family: "Qwen3.5-2B" },
      );
      for (const build of TRANSLATOR.builds) await engine.remove(build);
      engine.loads.length = 0;
      const host = createHost(engine, () => {});
      await send(host, 2, { type: "download", family: "Qwen3.5-2B" });
      expect(engine.loads).toEqual([LOADED[0]]);
    });

    it("doesn't keep the family from downloading when its own download fails", async () => {
      const engine = fakeEngine();
      const load = engine.load;
      engine.load = async (build, onProgress) => {
        if (build.id === LOADED[0]) throw new HostError("network", "Failed to fetch");
        await load(build, onProgress);
      };
      const host = createHost(engine, () => {});
      const reply = await send(host, 1, { type: "download", family: "Qwen3.5-2B" });
      expect(reply.at(-1)).toMatchObject({ kind: "error", code: "network" });
      expect(engine.loads).toEqual([LOADED[1]]);
    });

    it("leaves the report to the family when both fail, since a lighter family may work", async () => {
      const engine = fakeEngine();
      engine.load = async () => {
        throw new HostError("gpu-memory", "The WebGPU device was lost");
      };
      const host = createHost(engine, () => {});
      const reply = await send(host, 1, { type: "download", family: "Qwen3.5-2B" });
      expect(reply.at(-1)).toMatchObject({ kind: "error", code: "gpu-memory", model: "Qwen3.5-2B" });
    });

    it("is deleted with the last family, unloaded first", async () => {
      const engine = fakeEngine();
      const unload = vi.spyOn(engine, "unload");
      const host = createHost(engine, () => {});
      await send(host, 1, { type: "download", family: "Qwen3.5-2B" });
      await send(host, 2, { type: "download", family: "Qwen3.5-0.8B" });
      await send(host, 3, translate);
      await send(host, 4, { type: "delete", family: "Qwen3.5-2B" });
      expect(await downloaded(host, 5)).toBe(true);
      expect(unload).not.toHaveBeenCalled();
      await send(host, 6, { type: "delete", family: "Qwen3.5-0.8B" });
      expect(await downloaded(host, 7)).toBe(false);
      expect(unload).toHaveBeenCalledOnce();
    });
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
