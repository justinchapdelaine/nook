// GPU program (compute pipeline) creation, watched, paced and compiled
// ahead, for E10. Wrapping GPUDevice.prototype is the only way in without
// patching WebLLM.
//
// - WebLLM compiles the few programs its model library lists with
//   createComputePipelineAsync while loading. With pacing on, only
//   `concurrency` of those compile at a time, with a pause after each.
// - It compiles the rest (80 for Qwen3.5) the first time a reply needs them,
//   with the synchronous createComputePipeline, which holds up the browser's
//   GPU process, and with it every tab, until each compile is done. That is
//   the first-reply freeze. Those programs are recorded (WGSL code, entry
//   point and bind group layouts), so a later load can compile the same ones
//   ahead with the asynchronous call. Kept alive, a program compiled ahead
//   should let the browser answer the reply's synchronous call from its cache.

export type Pacing = { concurrency: number; pauseMs: number };

/** A program compiled with the synchronous call, as a later load can compile it again. */
export type SavedProgram = { code: string; entryPoint?: string; layouts: GPUBindGroupLayoutDescriptor[] };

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
/** The device WebLLM last used, which programs compiled ahead must be made on. */
let lastDevice: GPUDevice | undefined;
/** Programs compiled with the synchronous call since the last takeRecorded(). */
let recorded: SavedProgram[] = [];
/** Programs compiled ahead, kept alive so the browser can reuse them. */
let kept: GPUComputePipeline[] = [];
const moduleCode = new WeakMap<GPUShaderModule, string>();
const groupLayouts = new WeakMap<GPUBindGroupLayout, GPUBindGroupLayoutDescriptor>();
const pipelineLayouts = new WeakMap<GPUPipelineLayout, GPUBindGroupLayoutDescriptor[]>();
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
  const createModule = proto.createShaderModule;
  const createGroupLayout = proto.createBindGroupLayout;
  const createPipelineLayout = proto.createPipelineLayout;
  proto.createShaderModule = function (this: GPUDevice, descriptor: GPUShaderModuleDescriptor) {
    const module = createModule.call(this, descriptor);
    moduleCode.set(module, descriptor.code);
    return module;
  };
  proto.createBindGroupLayout = function (this: GPUDevice, descriptor: GPUBindGroupLayoutDescriptor) {
    const layout = createGroupLayout.call(this, descriptor);
    groupLayouts.set(layout, descriptor);
    return layout;
  };
  proto.createPipelineLayout = function (this: GPUDevice, descriptor: GPUPipelineLayoutDescriptor) {
    const layout = createPipelineLayout.call(this, descriptor);
    const groups = [...descriptor.bindGroupLayouts].map((group) => (group ? groupLayouts.get(group) : undefined));
    if (groups.every((group) => group !== undefined)) pipelineLayouts.set(layout, groups);
    return layout;
  };
  proto.createComputePipelineAsync = function (this: GPUDevice, descriptor: GPUComputePipelineDescriptor) {
    lastDevice = this;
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
    lastDevice = this;
    const start = performance.now();
    const code = moduleCode.get(descriptor.compute.module);
    const layouts = descriptor.layout === "auto" ? undefined : pipelineLayouts.get(descriptor.layout);
    if (code !== undefined && layouts) recorded.push({ code, entryPoint: descriptor.compute.entryPoint, layouts });
    try {
      return createSync.call(this, descriptor);
    } finally {
      stats.sync++;
      stats.syncMs += performance.now() - start;
    }
  };
}

/** The programs compiled with the synchronous call since the last call, and forgets them. */
export function takeRecorded(): SavedProgram[] {
  const list = recorded;
  recorded = [];
  return list;
}

/** Drops the programs compiled ahead, for example when their model unloads. */
export function releaseCompiledAhead(): void {
  kept = [];
}

/**
 * Compiles `programs` with the asynchronous call on the device WebLLM uses,
 * and keeps them alive. Resolves once all are compiled; a program that fails
 * to compile is skipped, since the reply compiles it again anyway.
 */
export async function compileAhead(
  programs: SavedProgram[],
): Promise<{ compiled: number; failed: number; firstError?: string }> {
  const device = lastDevice;
  if (!device) return { compiled: 0, failed: programs.length, firstError: "no device seen yet" };
  const results = await Promise.allSettled(
    programs.map((program) =>
      device.createComputePipelineAsync({
        layout: device.createPipelineLayout({
          bindGroupLayouts: program.layouts.map((layout) => device.createBindGroupLayout(layout)),
        }),
        compute: { module: device.createShaderModule({ code: program.code }), entryPoint: program.entryPoint },
      }),
    ),
  );
  kept = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  const failure = results.find((result) => result.status === "rejected");
  return {
    compiled: kept.length,
    failed: programs.length - kept.length,
    firstError: failure && String(failure.reason),
  };
}

/** Where a model's recorded programs are kept: a file per model in the origin private file system. */
const programsFile = (modelId: string) => `programs-${modelId}.json`;

/** Saves the programs a reply compiled with the synchronous call, for loads after a browser restart. */
export async function savePrograms(modelId: string, programs: SavedProgram[]): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const file = await root.getFileHandle(programsFile(modelId), { create: true });
  const writable = await file.createWritable();
  await writable.write(JSON.stringify(programs));
  await writable.close();
}

/** The programs saved for a model, or none. */
export async function savedPrograms(modelId: string): Promise<SavedProgram[]> {
  try {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle(programsFile(modelId))).getFile();
    return JSON.parse(await file.text()) as SavedProgram[];
  } catch {
    return [];
  }
}
