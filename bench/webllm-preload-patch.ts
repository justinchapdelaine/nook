import type { Plugin } from "vite";

/**
 * E10 experiment: a build-time patch to WebLLM 0.2.89 that compiles every GPU program while the
 * model loads, instead of only the first program module's.
 *
 * A model library holds several WebGPU program modules. WebLLM preloads only the programs of the
 * first one (through the VM's `webgpu.get_fmap`), asynchronously. The rest compile on first use,
 * synchronously, during the first reply; on Windows that blocks the browser's GPU process and
 * freezes every tab until the browser has cached them.
 *
 * The patch wraps the runtime's loader for those modules (`ffi.Module.load_from_bytes.webgpu`),
 * keeps each module it loads, and preloads all of them in place of the first one alone. It only
 * acts when the bench host sets `globalThis.__nookPreloadAllPrograms`, so one build can compare
 * both. The injected code calls only WebLLM's own runtime, no web APIs.
 *
 * Qwen3.5-0.8B's library has two modules: 9 programs and 139. A first reply compiles about 80 of
 * the 139, so this compiles some that a reply may never use; they compile in the background.
 */

const FLAG = "__nookPreloadAllPrograms";

// Anchors in the published lib/index.js of @mlc-ai/web-llm 0.2.89. The build fails if one is missing.
const AFTER_INIT = "tvm.initWebGPU(gpuDetectOutput.device);";
const PRELOAD = "yield newPipeline.asyncLoadWebGPUPipelines();";

const recordModules = `
            const nookProgramModules = [];
            if (globalThis.${FLAG}) {
                const nookLoad = tvm.withNewScope(() => tvm.detachFromCurrentScope(tvm.getGlobalFunc("ffi.Module.load_from_bytes.webgpu")));
                tvm.registerFunc("ffi.Module.load_from_bytes.webgpu", (...args) => {
                    const mod = tvm.detachFromCurrentScope(nookLoad(...args));
                    nookProgramModules.push(mod);
                    return mod;
                }, true);
            }`;

const preloadAll = `if (nookProgramModules.length > 0) {
                try {
                    for (const mod of nookProgramModules) {
                        yield tvm.asyncLoadWebGPUPipelines(mod);
                    }
                } finally {
                    for (const mod of nookProgramModules) mod.dispose();
                }
            } else {
                ${PRELOAD}
            }`;

export function preloadAllPrograms(): Plugin {
  return {
    name: "nook-bench:webllm-preload-all-programs",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").includes("/@mlc-ai/web-llm/lib/index.js")) return;
      for (const anchor of [AFTER_INIT, PRELOAD]) {
        if (code.split(anchor).length !== 2) {
          throw new Error(
            `WebLLM preload patch: expected "${anchor}" once in ${id}; update the patch for this version`,
          );
        }
      }
      return code.replace(AFTER_INIT, AFTER_INIT + recordModules).replace(PRELOAD, preloadAll);
    },
  };
}
