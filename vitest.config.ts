import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Pure logic runs in Node; DOM logic (files named *.browser.test.ts) runs in
// headless Chromium through Vitest's browser mode.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["build/**/*.test.ts", "extension/**/*.test.ts", "bench/**/*.test.ts"],
          exclude: ["**/*.browser.test.ts"],
        },
      },
      {
        test: {
          name: "browser",
          include: ["extension/**/*.browser.test.ts"],
          browser: {
            enabled: true,
            headless: true,
            // Headless Chromium hides scrollbars by default; keep them, as a desktop browser has them.
            provider: playwright({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } }),
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
