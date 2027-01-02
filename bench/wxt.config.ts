import { defineConfig } from "wxt";
import { BUILD, EXTENSION_PAGES_CSP, MINIMUM_CHROME } from "../build/shared.ts";
import { patchWebLLM } from "../build/webllm-patches.ts";
import { PRELOAD_FLAG } from "./lib/protocol.ts";

// Nook Bench: a test harness, not the Nook extension. It measures what
// docs/discovery.md left open (experiments E1 to E12) on real hardware.
export default defineConfig({
  imports: false,
  vite: () => ({
    // Nook's patches. The one for the first-reply freeze is behind a flag the host sets per load, so E10 can compare.
    ...patchWebLLM(PRELOAD_FLAG),
    build: BUILD,
  }),
  zip: { artifactTemplate: "nook-bench-{{version}}-chrome.zip" },
  manifest: {
    name: "Nook Bench",
    // Bump when the harness changes; the results block records it.
    version: "0.1.32",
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
    content_security_policy: { extension_pages: EXTENSION_PAGES_CSP },
  },
});
