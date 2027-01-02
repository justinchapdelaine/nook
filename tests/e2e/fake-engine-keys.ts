// Where the fake engine (fake-engine.ts) keeps its state in Cache Storage,
// apart from the engine itself so the Playwright tests can import these
// without loading the extension modules it builds on.

export const CACHE = "nook-fake-models";
export const cacheKey = (id: string) => `https://fake.invalid/${id}`;
export const FAIL_NEXT_LOAD = cacheKey("fail-next-load");
export const HOLD_DOWNLOADS = cacheKey("hold-downloads");
export const SLOW_NEXT_CHECK = cacheKey("slow-next-check");
export const NO_WEBGPU = cacheKey("no-webgpu");
