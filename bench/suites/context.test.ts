import { describe, expect, it } from "vitest";
import type { HostClient } from "../lib/client";
import { MODELS } from "../lib/models";
import type { RunContext } from "./context";
import { withModel } from "./context";

/** A host that loads fine and fails to unload, as one that stopped responding after the run would. */
function failingUnload(): HostClient {
  return {
    host: "offscreen",
    request: async (request: { type: string }) => {
      if (request.type === "load") return { ms: 1000 };
      throw new Error("offscreen host stopped responding");
    },
  } as unknown as HostClient;
}

function context(log: string[]): RunContext {
  return {
    log: (message: string) => log.push(message),
    warn: (message: string) => log.push(message),
    status: () => {},
    askVram: async () => null,
  } as unknown as RunContext;
}

describe("withModel", () => {
  const model = MODELS[0] as (typeof MODELS)[number];

  it("keeps the run's results when unloading fails, and logs the failure", async () => {
    const log: string[] = [];
    const run = await withModel(context(log), failingUnload(), model, async () => "scores");
    expect(run.result).toBe("scores");
    expect(log.at(-1)).toMatch(/^Unloading .* failed \(Error: offscreen host stopped responding\)/);
  });

  it("keeps the run's own error when unloading fails too", async () => {
    const log: string[] = [];
    const run = withModel(context(log), failingUnload(), model, async () => {
      throw new Error("out of GPU memory");
    });
    await expect(run).rejects.toThrow("out of GPU memory");
  });
});
