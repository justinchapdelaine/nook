import { defineConfig } from "@playwright/test";

// Loads the test build of the extension and the bench (npm run test:e2e
// builds both) in headless Chromium. There is no real GPU here: WebGPU runs
// on SwiftShader, so these tests check that things work, never how fast.
// Each test has a browser profile of its own, so they run side by side: as
// many as GitHub's runners have cores.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  fullyParallel: true,
  workers: 4,
  reporter: "list",
});
