// GPU program (compute pipeline) creation, watched and optionally paced, for
// E10. WebLLM asks for every one of a model's pipelines at once with
// createComputePipelineAsync after the weights are on the GPU; that burst is
// one suspect for the browser-wide freeze on first load. Wrapping
// GPUDevice.prototype is the only way in without patching WebLLM: it records
// when pipelines are created, and with pacing on, lets only `concurrency`
// compile at a time, with a pause after each.

export type Pacing = { concurrency: number; pauseMs: number };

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
let pacing: Pacing | undefined;
let active = 0;
const waiting: (() => void)[] = [];

/** Starts counting afresh and sets the pacing for the pipelines created from now on (none: WebLLM's own burst). */
export function resetPipelines(next?: Pacing): void {
  stats = emptyStats();
  pacing = next;
}

export const pipelineStats = (): PipelineStats => ({ ...stats });

/** Runs `task` once fewer than `concurrency` paced tasks are running; the next starts `pauseMs` after one finishes. */
async function paced<T>(limits: Pacing, task: () => Promise<T>): Promise<T> {
  if (active >= limits.concurrency) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await task();
  } finally {
    setTimeout(() => {
      active--;
      waiting.shift()?.();
    }, limits.pauseMs);
  }
}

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
    const result = pacing ? paced(pacing, create) : create();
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
