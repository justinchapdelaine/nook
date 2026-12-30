import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * Build-time patches to WebLLM 0.2.89. Nook and Nook Bench both build with them. The build fails
 * if an update to WebLLM changes the code they replace.
 *
 * 1. Every GPU program compiles while the model loads, instead of only the first program module's.
 *
 * A model library holds several WebGPU program modules. WebLLM compiles ahead only the programs of
 * the first one (through the VM's `webgpu.get_fmap`), asynchronously. The rest compile on first
 * use, synchronously, during the first reply; on Windows that blocks the browser's GPU process and
 * freezes every tab until the browser has cached them. Bench experiment E10 measured it
 * (docs/bench-results.md): with this patch the first reply after a browser restart no longer
 * freezes, and the cold load takes about 5 s longer, in the background.
 *
 * The patch wraps the runtime's loader for those modules (`ffi.Module.load_from_bytes.webgpu`),
 * keeps each module it loads, and preloads all of them in place of the first one alone. The
 * injected code calls only WebLLM's own runtime. With `preloadFlag`, it acts only while
 * `globalThis[preloadFlag]` is true, so the bench can compare both in one build.
 *
 * Not on a software GPU (SwiftShader, as in the cloud tests): nothing there holds up the browser's
 * drawing, and SwiftShader loses the device compiling these programs, which would turn a working
 * load into a failed one. It loses it in the first reply anyway, as with stock WebLLM.
 *
 * Qwen3.5's q4f16 libraries have two modules: 9 programs and 145. A reply uses about 89, so this
 * compiles some that may never run; they cost only load time.
 *
 * 2. Bind groups are reused (bind-groups.ts), instead of created anew for every GPU step.
 *
 * They pile up until the browser collects garbage, and on Windows a long page's pile can lose the
 * GPU device, and the reply with it (docs/architecture.md, "GPU object reuse").
 *
 * Vite bundles workers with their own plugin list, and WebLLM runs in a worker, so `patchWebLLM`
 * returns a config fragment covering both (and dev pre-bundling), to spread into a Vite config.
 */

// Anchors in the published lib/index.js of @mlc-ai/web-llm 0.2.89.
const AFTER_INIT = "tvm.initWebGPU(gpuDetectOutput.device);";
const PRELOAD = "yield newPipeline.asyncLoadWebGPUPipelines();";
const BIND = "compute.setBindGroup(0, this.device.createBindGroup({";

const REUSE = "compute.setBindGroup(0, nookReuseBindGroup(this.device, {";
const importReuse = `import { reuseBindGroup as nookReuseBindGroup } from ${JSON.stringify(
  fileURLToPath(new URL("./bind-groups.ts", import.meta.url)),
)};\n`;

const recordModules = (enabled: string) => `
            const nookProgramModules = [];
            const nookInfo = gpuDetectOutput.adapterInfo;
            const nookSoftwareGpu = nookInfo.isFallbackAdapter === true || /swiftshader/i.test(nookInfo.vendor + " " + nookInfo.architecture);
            if (${enabled} && !nookSoftwareGpu) {
                const nookLoad = tvm.withNewScope(() => tvm.detachFromCurrentScope(tvm.getGlobalFunc("ffi.Module.load_from_bytes.webgpu")));
                tvm.registerFunc("ffi.Module.load_from_bytes.webgpu", (...args) => {
                    const mod = tvm.detachFromCurrentScope(nookLoad(...args));
                    nookProgramModules.push(mod);
                    return mod;
                }, true);
            }`;

// The weights have already reported progress 1, and each module's compile would report its own 0
// to 1 again, for seconds on a cold browser: progress holds at 1 instead of going back.
const preloadAll = `if (nookProgramModules.length > 0) {
                const nookProgress = tvm.initProgressCallback;
                tvm.initProgressCallback = nookProgress.map((report) => (info) => report({ ...info, progress: 1 }));
                try {
                    for (const mod of nookProgramModules) {
                        yield tvm.asyncLoadWebGPUPipelines(mod);
                    }
                } finally {
                    tvm.initProgressCallback = nookProgress;
                    for (const mod of nookProgramModules) mod.dispose();
                }
            } else {
                ${PRELOAD}
            }`;

/**
 * The Vite config fragment that applies the patches to the page bundles and to workers.
 * `preloadFlag`: the name of a global that turns the first patch on, for comparing; left out, it is
 * always on.
 */
export function patchWebLLM(preloadFlag?: string) {
  const plugin = patchPlugin(preloadFlag ? `globalThis.${preloadFlag} === true` : "true");
  return {
    plugins: [plugin],
    worker: { plugins: () => [plugin] },
    // Dev servers pre-bundle dependencies without plugins, which would skip the patches.
    optimizeDeps: { exclude: ["@mlc-ai/web-llm"] },
  };
}

function patchPlugin(preloadEnabled: string): Plugin {
  return {
    name: "nook:webllm-patches",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").includes("/@mlc-ai/web-llm/lib/index.js")) return;
      for (const anchor of [AFTER_INIT, PRELOAD, BIND]) {
        if (code.split(anchor).length !== 2) {
          throw new Error(`WebLLM patches: expected "${anchor}" once in ${id}; update them for this version`);
        }
      }
      return (
        importReuse +
        code
          .replace(AFTER_INIT, AFTER_INIT + recordModules(preloadEnabled))
          .replace(PRELOAD, preloadAll)
          .replace(BIND, REUSE)
      );
    },
  };
}
