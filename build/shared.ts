// What Nook and the bench build alike, so the bench measures what Nook ships.

/** The oldest Chrome both run on. */
export const MINIMUM_CHROME = "153";

/** Vite's build options. */
export const BUILD = {
  // WebLLM is about 6 MB and is bundled whole into the engine worker, or each of the bench's hosts.
  chunkSizeWarningLimit: 8000,
  // The same browser floor as minimum_chrome_version. Vite's older default
  // made the CSS minifier rewrite light-dark() into variables that only its
  // own rewrite of color-scheme sets, which the in-page panels' styles (a JS
  // string) never get, so their colours vanished.
  cssTarget: `chrome${MINIMUM_CHROME}`,
};

/** The pages' content security policy. WebLLM compiles its model library, WebAssembly, at runtime. */
export const EXTENSION_PAGES_CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";
