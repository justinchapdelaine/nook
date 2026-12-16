// GPU program (compute pipeline) creation, counted and paced, for E10.
// Wrapping GPUDevice.prototype is the only way in without patching WebLLM.
//
// - WebLLM compiles programs it knows ahead with createComputePipelineAsync
//   while loading. With pacing on, they compile one at a time, with a pause
//   after each.
// - Stock WebLLM compiles most of them (80 for Qwen3.5) the first time a reply
//   needs them, with the synchronous createComputePipeline, which holds up the
//   browser's GPU process, and with it every tab: the first-reply freeze.
//   Nook's build patch (build/webllm-preload-all.ts) moves them into the load.
import { oneAtATime } from "../../extension/core/one-at-a-time";

/** One program compiles at a time, and the next starts `pauseMs` after one finishes. */
export type Pacing = { pauseMs: number };

/** Pipelines created since the last reset. Times are epoch ms, comparable across extension contexts. */
export type PipelineStats = {
  /** createComputePipelineAsync calls. */
  async: number;
  firstAsyncAt: number | null;
  lastAsyncDoneAt: number | null;
  /** createComputePipeline calls (synchronous), and the time spent in them. */
  sync: number;
  syncMs: number;
};

/** Wall-clock time in ms with sub-millisecond precision, the same clock in every context. */
export const epochNow = () => performance.timeOrigin + performance.now();

const emptyStats = (): PipelineStats => ({ async: 0, firstAsyncAt: null, lastAsyncDoneAt: null, sync: 0, syncMs: 0 });

let stats = emptyStats();
/** With pacing on, the queue this load's programs compile through. */
let paced: { queue: ReturnType<typeof oneAtATime>; pauseMs: number } | undefined;

/** Starts counting afresh and sets the pacing for the pipelines created from now on (none: WebLLM's own burst). */
export function resetPipelines(next?: Pacing): void {
  stats = emptyStats();
  paced = next && { queue: oneAtATime(), pauseMs: next.pauseMs };
}

export const pipelineStats = (): PipelineStats => ({ ...stats });

const pause = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : undefined);

/** Installs the wrappers once. A context without WebGPU is left alone. */
export function watchPipelines(): void {
  if (typeof GPUDevice === "undefined") return;
  const proto = GPUDevice.prototype;
  const createAsync = proto.createComputePipelineAsync;
  const createSync = proto.createComputePipeline;
  proto.createComputePipelineAsync = function (this: GPUDevice, descriptor: GPUComputePipelineDescriptor) {
    const counted = stats;
    counted.async++;
    counted.firstAsyncAt ??= epochNow();
    const create = () => createAsync.call(this, descriptor);
    const pacing = paced;
    const result = pacing
      ? pacing.queue(async () => {
          try {
            return await create();
          } finally {
            await pause(pacing.pauseMs);
          }
        })
      : create();
    return result.finally(() => {
      counted.lastAsyncDoneAt = epochNow();
    });
  };
  proto.createComputePipeline = function (this: GPUDevice, descriptor: GPUComputePipelineDescriptor) {
    const start = performance.now();
    try {
      return createSync.call(this, descriptor);
    } finally {
      stats.sync++;
      stats.syncMs += performance.now() - start;
    }
  };
}
