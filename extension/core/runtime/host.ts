// The inference host: serves client requests with one engine, through the
// scheduler. It runs in the offscreen document's worker; the document
// relays each client port's messages here, tagged with the port's id.
import type { EmbedderBuild, ModelBuild } from "../models";
import { EMBEDDER, FAMILIES, findFamily, gigabytes, pickBuild, TRANSLATOR } from "../models";
import type { Engine } from "./engine";
import { HostError } from "./engine";
import type { ClientMessage, HostMessage, HostRequest, HostResults, ModelStatus } from "./protocol";
import { HEARTBEAT_MS } from "./protocol";
import { CancelledError, Scheduler, type Ticket } from "./scheduler";

type Send = (message: HostMessage) => void;

/** What the offscreen document needs to know to decide when to close: whether work is queued or running, and whether a model is loaded. */
export interface HostState {
  busy: boolean;
  loaded: boolean;
}

export function createHost(engine: Engine, onStateChange: (state: HostState) => void) {
  let busy = false;
  /** The build loaded in the engine, if any. */
  let loaded: ModelBuild | undefined;
  /** Whether the embedding model is loaded, beside that build or on its own. */
  let embedderLoaded = false;
  let sent: HostState = { busy, loaded: false };
  /** Tells the document when the state it last heard of changes. */
  const notify = () => {
    const state = { busy, loaded: loaded !== undefined || embedderLoaded };
    if (state.busy === sent.busy && state.loaded === sent.loaded) return;
    sent = state;
    onStateChange(state);
  };
  const setLoaded = (build: ModelBuild | undefined) => {
    loaded = build;
    notify();
  };
  const setEmbedderLoaded = (now: boolean) => {
    embedderLoaded = now;
    notify();
  };
  const scheduler = new Scheduler((now) => {
    busy = now;
    notify();
  });
  /** Open tickets by port, then request id, so a closed port's work can be cancelled. */
  const open = new Map<number, Map<number, Ticket<unknown>>>();
  let f16: Promise<boolean> | undefined;
  /** Downloads by family, each with the clients following its progress. */
  type Progress = (text: string, fraction: number) => void;
  const downloads = new Map<string, { result: Promise<null>; followers: Set<Progress> }>();
  /** Why each model failed to download, for the requests that wait for the downloads under way. */
  const failures = new Map<string, unknown>();

  const hasF16 = () => {
    f16 ??= engine.hasF16().catch((error: unknown) => {
      f16 = undefined;
      throw error;
    });
    return f16;
  };

  /** The family the user picked, or the translator. */
  const modelOf = (id: string) => (id === TRANSLATOR.id ? TRANSLATOR : familyOf(id));
  const familyOf = (id: string) => {
    const family = findFamily(id);
    if (!family) throw new Error(`Unknown model ${id}`);
    return family;
  };
  const buildFor = async (id: string): Promise<ModelBuild> => {
    const model: { id: string; builds: ModelBuild[] } = modelOf(id);
    return pickBuild(model, await hasF16());
  };
  const embedderBuild = async () => pickBuild(EMBEDDER, await hasF16());

  async function load(build: ModelBuild, progress: Progress): Promise<void> {
    if (loaded?.id === build.id) return;
    setLoaded(undefined);
    // Loading takes the most GPU memory, so the embedding model makes way. It's small, and comes
    // back beside this one within a second or two the next time tabs are grouped.
    await unloadEmbedder();
    await engine.load(build, progress);
    setLoaded(build);
  }

  async function loadEmbedder(build: EmbedderBuild, progress: Progress): Promise<void> {
    if (embedderLoaded) return;
    try {
      await engine.loadEmbedder(build, progress);
    } catch (error) {
      // Making room on the GPU doesn't help a failed download.
      if (!loaded || (error instanceof HostError && error.code !== "gpu-memory")) throw error;
      // Most likely this GPU can't hold both (WebLLM doesn't always say so), so the language model makes way
      // in turn, and loads again when next needed.
      await unloadLanguageModel();
      await engine.loadEmbedder(build, progress);
    }
    setEmbedderLoaded(true);
  }

  // Neither unload fails: that must not stop what the model makes way for, and its next load starts
  // it afresh anyway.
  async function unloadLanguageModel(): Promise<void> {
    if (!loaded) return;
    setLoaded(undefined);
    await engine.unload().catch((error: unknown) => console.warn("Nook: couldn't unload the language model", error));
  }

  async function unloadEmbedder(): Promise<void> {
    if (!embedderLoaded) return;
    setEmbedderLoaded(false);
    await engine
      .unloadEmbedder()
      .catch((error: unknown) => console.warn("Nook: couldn't unload the embedding model", error));
  }

  /** Fails with "not-downloaded" when a build's files aren't there. Only a download from the setup or settings page, which the user agreed to, may fetch them. */
  async function requireDownloaded(build: ModelBuild | EmbedderBuild, label: string): Promise<void> {
    if (!(await engine.isCached(build))) throw new HostError("not-downloaded", `${label} isn't downloaded yet`);
  }

  /** Fails with "no-space" before a download that can't fit, rather than near its end. */
  async function checkSpace(downloadMB: number): Promise<void> {
    if (downloadMB === 0) return;
    // Where the browser can't say, the download goes ahead and a full disk fails it later.
    const { quota, usage } = (await navigator.storage?.estimate().catch(() => undefined)) ?? {};
    if (quota === undefined || usage === undefined) return;
    const free = (quota - usage) / 1e6;
    // The whole download is compared, even when an interrupted one left part of it cached:
    // the host can't tell those parts from other data, and a check that lets through
    // a download that can't fit is worse than one that asks for room it may not need.
    if (free < downloadMB)
      throw new HostError("no-space", `the model needs ${gigabytes(downloadMB)} and ${gigabytes(free)} is free`);
  }

  /**
   * Starts a family's download, or joins the one under way. Cancelling only
   * stops following it: the user asked for the download, and a page closing
   * (or WebLLM, which can't stop a load part-way) shouldn't waste it.
   */
  function download(family: string, send: Send, id: number): Ticket<null> {
    let entry = downloads.get(family);
    if (!entry) {
      // Nothing waits for the downloads before this one any more.
      if (downloads.size === 0) failures.clear();
      const followers = new Set<Progress>();
      const result = scheduler.add({
        priority: "user",
        run: async () => {
          scheduler.tellWaiting();
          const embedder = await embedderBuild();
          const languageModel = async (model: string) => {
            const build = await buildFor(model);
            return { model, build, load: (progress: Progress) => load(build, progress) };
          };
          const languageModels = [await languageModel(TRANSLATOR.id), await languageModel(family)];
          // The small one first, and the family last, so it is what stays loaded. Loading is how WebLLM downloads.
          const parts = [
            { model: EMBEDDER.id, build: embedder, load: (progress: Progress) => loadEmbedder(embedder, progress) },
            ...languageModels,
          ];
          const cached = await Promise.all(parts.map(({ build }) => engine.isCached(build)));
          const missing = parts.filter((_, i) => !cached[i]);
          const sizeOf = (list: typeof parts) => list.reduce((sum, { build }) => sum + build.downloadMB, 0);
          await checkSpace(sizeOf(missing)).catch((error: unknown) => {
            for (const { model } of missing) failures.set(model, error);
            throw error;
          });
          // With nothing to fetch, loading the language models is what was asked for: an earlier try
          // may have failed once their files were there.
          const wanted = missing.length > 0 ? missing : languageModels;
          const whole = sizeOf(wanted);
          let before = 0;
          /** Each model does its own work, so one that fails doesn't keep the others from arriving. The last failure is reported at the end: the family's, if it failed, since a lighter one may work. */
          let failure: unknown;
          for (const { model, build, load } of wanted) {
            const start = before;
            before += build.downloadMB;
            await load((text, fraction) => {
              for (const follow of followers) follow(text, (start + fraction * build.downloadMB) / whole);
            }).catch((error: unknown) => {
              failure = error instanceof HostError ? new HostError(error.code, error.message, model) : error;
              failures.set(model, failure);
            });
          }
          if (failure !== undefined) throw failure;
          return null;
        },
      }).result;
      entry = { result, followers };
      downloads.set(family, entry);
      void result.then(
        () => downloads.delete(family),
        () => downloads.delete(family),
      );
    }
    const follow: Progress = (text, fraction) => send({ id, kind: "progress", text, fraction });
    const { followers } = entry;
    followers.add(follow);
    const cancelled = Promise.withResolvers<never>();
    return {
      result: Promise.race([entry.result, cancelled.promise]).finally(() => followers.delete(follow)),
      cancel: () => cancelled.reject(new CancelledError()),
    };
  }

  function job(request: HostRequest, send: Send, id: number): Ticket<unknown> {
    switch (request.type) {
      case "models": {
        // Only reads the cache, so it skips the GPU queue: the setup and settings pages shouldn't wait
        // behind a download or a reply to show its status.
        const result = (async (): Promise<HostResults["models"]> => {
          const f16 = await hasF16();
          const families = await Promise.all(
            FAMILIES.map(async (family): Promise<ModelStatus> => {
              const build = pickBuild(family, f16);
              const downloaded = await engine.isCached(build);
              return { family: family.id, build: build.id, downloaded, downloading: downloads.has(family.id) };
            }),
          );
          return {
            families,
            translatorDownloaded: await engine.isCached(pickBuild(TRANSLATOR, f16)),
            embedderDownloaded: await engine.isCached(pickBuild(EMBEDDER, f16)),
          };
        })();
        return { result, cancel() {} };
      }
      case "download":
        return download(request.family, send, id);
      case "delete":
        return scheduler.add({
          priority: "user",
          run: async () => {
            const removeModel = async ({ builds }: { builds: ModelBuild[] }) => {
              if (builds.some((b) => b.id === loaded?.id)) await unloadLanguageModel();
              for (const build of builds) await engine.remove(build);
            };
            const family = familyOf(request.family);
            await removeModel(family);
            const others = FAMILIES.filter((f) => f !== family).flatMap((f) => f.builds);
            const kept = await Promise.all(others.map((build) => engine.isCached(build)));
            if (!kept.includes(true)) {
              await removeModel(TRANSLATOR);
              await unloadEmbedder();
              for (const build of EMBEDDER.builds) await engine.remove(build);
            }
            return null;
          },
        });
      case "generate": {
        const { family, priority, ...rest } = request.request;
        let waiting = false;
        /** Stays set once it has waited for a download, also when it is stopped and started again. */
        let waited = false;
        const onWait = () => {
          if (!waiting) send({ id, kind: "waiting" });
          waiting = waited = true;
        };
        if (downloads.size > 0) onWait();
        return scheduler.add({
          priority,
          model: family,
          onWait,
          run: async (signal, attempt): Promise<HostResults["generate"]> => {
            if (waiting) send({ id, kind: "progress", text: "The download is over", fraction: 1 });
            waiting = false;
            if (attempt > 0) send({ id, kind: "restart" });
            const build = await buildFor(family);
            if (loaded?.id !== build.id) {
              // When the download it waited for failed, that is why the model isn't here.
              if (waited && failures.has(family) && !(await engine.isCached(build))) throw failures.get(family);
              await requireDownloaded(build, modelOf(family).label);
              await load(build, (text, fraction) => send({ id, kind: "progress", text, fraction }));
            }
            // Cancelled or preempted while the model loaded: don't start the reply.
            if (signal.aborted) return { finishReason: "abort" };
            try {
              return await engine.generate(rest, (text) => send({ id, kind: "delta", text }), signal);
            } catch (error) {
              // A failed reply (for example a lost GPU device) can leave the engine without
              // its pipeline, so load the model again next time rather than trust it.
              setLoaded(undefined);
              throw error;
            }
          },
        });
      }
      case "embed": {
        const { texts } = request;
        // Group tabs has another way to go on, so it hears at once rather than after the whole download.
        if (downloads.size > 0) throw new HostError("downloading", "A model is still downloading");
        return scheduler.add({
          priority: "user",
          run: async (signal): Promise<HostResults["embed"]> => {
            const build = await embedderBuild();
            while (true) {
              const loadedBefore = embedderLoaded;
              if (!embedderLoaded) {
                await requireDownloaded(build, EMBEDDER.label);
                await loadEmbedder(build, (text, fraction) => send({ id, kind: "progress", text, fraction }));
              }
              // Cancelled while the model loaded: nobody reads the result.
              if (signal.aborted) return [];
              try {
                return await engine.embed(texts);
              } catch (error) {
                // It has an engine of its own, so nothing else frees its GPU memory.
                await unloadEmbedder();
                if (!loadedBefore) throw error;
                // The GPU device was most likely lost since the last use (after sleep, say), and the
                // language model's with it. So load this one afresh and try once more, and the other
                // when it is next needed.
                await unloadLanguageModel();
              }
            }
          },
        });
      }
      default: {
        // A client from another version of the extension can send a type this host doesn't know.
        const type = (request as { type?: unknown }).type;
        return { result: Promise.reject(new Error(`Unknown request: ${String(type)}`)), cancel() {} };
      }
    }
  }

  /** Handles one message from a client port. */
  function receive(portId: number, message: ClientMessage, send: Send): void {
    const tickets = open.get(portId) ?? new Map<number, Ticket<unknown>>();
    open.set(portId, tickets);
    const { id } = message;
    if ("cancel" in message) {
      tickets.get(id)?.cancel();
      return;
    }
    let ticket: Ticket<unknown>;
    try {
      ticket = job(message.request, send, id);
    } catch (error) {
      // A malformed request (from another version, say) gets an error reply like any failure.
      ticket = { result: Promise.reject(error), cancel() {} };
    }
    const heartbeat = setInterval(() => send({ id, kind: "alive" }), HEARTBEAT_MS);
    tickets.set(id, ticket);
    ticket.result
      .then(
        (result) => send({ id, kind: "result", result }),
        (error: unknown) => {
          if (error instanceof CancelledError) send({ id, kind: "error", error: error.message, code: "cancelled" });
          else if (error instanceof HostError)
            send({ id, kind: "error", error: error.message, code: error.code, model: error.model });
          else send({ id, kind: "error", error: error instanceof Error ? error.message : String(error) });
        },
      )
      .finally(() => {
        clearInterval(heartbeat);
        tickets.delete(id);
      });
  }

  /** A client port closed: cancel what it was waiting for, since nobody will read the result. */
  function disconnected(portId: number): void {
    for (const ticket of open.get(portId)?.values() ?? []) ticket.cancel();
    open.delete(portId);
  }

  return { receive, disconnected };
}
