import { defineConfig } from "wxt";
import { preloadAllPrograms } from "../build/webllm-preload-all.ts";

// Kept in step with MINIMUM_CHROME in extension/wxt.config.ts.
const MINIMUM_CHROME = "153";

// Set by the host for each load (lib/host.ts).
const PRELOAD_FLAG = "__nookPreloadAllPrograms";

// Nook Bench: a test harness, not the Nook extension. It measures what
// docs/discovery.md left open (experiments E1 to E10) on real hardware.
export default defineConfig({
  imports: false,
  vite: () => ({
    // Nook's fix for the first-reply freeze, here behind a flag so E10 can compare (see the file).
    plugins: [preloadAllPrograms(PRELOAD_FLAG)],
    // The offscreen host runs WebLLM in a dedicated worker, which Vite bundles with its own plugins.
    worker: { plugins: () => [preloadAllPrograms(PRELOAD_FLAG)] },
    build: {
      // WebLLM is about 6 MB and is bundled whole into each host.
      chunkSizeWarningLimit: 8000,
      // As in the extension: build CSS for the minimum Chrome, so light-dark() isn't rewritten.
      cssTarget: `chrome${MINIMUM_CHROME}`,
    },
  }),
  zip: { artifactTemplate: "nook-bench-{{version}}-chrome.zip" },
  manifest: {
    name: "Nook Bench",
    // Bump when the harness changes; the results block records it.
    version: "0.1.18",
    description: "Benchmarks for Nook: on-device model hosting, speed, memory and translation quality.",
    minimum_chrome_version: MINIMUM_CHROME,
    permissions: [
      "contextMenus",
      "activeTab",
      "scripting",
      "offscreen",
      "storage",
      "unlimitedStorage",
      "tabGroups",
      "sessions",
      "publicSuffix",
    ],
    optional_permissions: ["tabs"],
    action: { default_title: "Open Nook Bench" },
    content_security_policy: {
      // WebLLM compiles its model library (WebAssembly) at runtime.
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
  },
});
