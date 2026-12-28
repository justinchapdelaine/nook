import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Worker } from "@playwright/test";
import { test as base, chromium } from "@playwright/test";

const ROOT = join(import.meta.dirname, "../..");

interface Fixtures {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
}

interface WorkerFixtures {
  /** Port of a local web server that answers each path in PAGES with that page, and any other with a small test page. */
  sitePort: number;
}

/** Text for more than one request, a different sentence each time, so the uppercase reply isn't taken for a loop. */
export const LONG_PARAGRAPH = ["salon", "bureau", "couloir", "jardin", "grenier", "garage", "balcon", "voisin"]
  .map((place) => `Le chat dort longtemps sur le canapé du ${place}, puis il part chercher un bol de lait tiède. `)
  .join("");

/** Fixed pages the test server knows, by path. */
const PAGES: Record<string, string> = {
  "/french": `<!doctype html><html lang="en"><title>Article</title>
    <p id="text">Le chat dort sur le canapé depuis ce matin, et personne ne veut le réveiller.</p>`,
  "/form": `<!doctype html><html lang="en"><title>Form</title>
    <textarea id="field">Le chat dort sur le canapé depuis ce matin.</textarea>`,
  // A French article with what page translation must handle: formatting, a list, a table, code,
  // a form field, an English quote, a long paragraph, a list on one line with separators drawn by CSS,
  // and a section far below the first screen.
  "/article": `<!doctype html><html lang="fr"><title>Article</title>
    <h1 id="title">Le chat et le canapé</h1>
    <p id="plain">Le chat dort sur le canapé depuis ce matin, et personne ne veut le réveiller.</p>
    <p id="formatted">Le chat est <b>très</b> fatigué, dit <a id="link" href="/vet">le vétérinaire</a> du quartier.</p>
    <ul><li id="item">Une couverture bien chaude pour la nuit</li><li>Un bol de lait tiède</li></ul>
    <table><tr><td id="cell">Le chat mange deux fois par jour</td></tr></table>
    <pre><code id="code">const chat = "endormi";</code></pre>
    <input id="field" value="Le chat dort">
    <p id="quote">The cat has been asleep on the sofa since this morning, and nobody wants to wake it up today.</p>
    <p id="long">${LONG_PARAGRAPH}</p>
    <style>.row, .row li { display: inline; } .row li:not(:last-child)::after { content: " · "; }</style>
    <div><b>En cours</b> : <ul class="row"><li id="ev1">La guerre civile au Soudan</li><li id="ev2">La coupe du monde de football</li></ul></div>
    <div style="height: 3000px"></div>
    <p id="far">Le chat se réveille enfin quand le soleil se couche sur la ville.</p>`,
  "/english": `<!doctype html><html lang="en"><title>Article</title>
    <p id="text">The cat has been asleep on the sofa since this morning, and nobody wants to wake it.</p>`,
  // A long English article with a menu around it: Summarize page reads only the article, in two parts.
  "/long": `<!doctype html><html lang="en"><title>Lighthouses</title>
    <nav><a href="/">Home</a> <a href="/menu-item">Menu item</a></nav>
    <article><h1>Lighthouse keepers</h1>${Array.from(
      { length: 24 },
      (_, i) =>
        `<p>Keepers paragraph ${i + 1}. ${"The keepers of the northern lighthouses spent long winters alone, guiding ships home through fog and storm. ".repeat(7)}</p>`,
    ).join("")}</article>
    <footer>Footer text</footer>`,
  // An image with text, opened in a tab of its own: a document, but not a web page.
  "/drawing.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"><text x="10" y="30">Le chat dort</text></svg>`,
};

/**
 * A Playwright test that loads one built extension in headless Chromium.
 * Every host name resolves to a local web server, so tests can open tabs on
 * any site (`https` is not served, so use `http://` URLs). With network on,
 * only example.com and names ending in .test do.
 */
function extensionTest(outputDir: string, { network = false, opensSetup = false } = {}) {
  const extension = join(ROOT, outputDir);
  return base.extend<Fixtures, WorkerFixtures>({
    sitePort: [
      // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures need the object pattern.
      async ({}, use) => {
        // The pages are fixed and never echo the request, so nothing a test sends can end up as markup.
        const server = createServer((request, response) => {
          const path = URL.parse(request.url ?? "/", "http://localhost")?.pathname ?? "/";
          response.setHeader("content-type", path.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8");
          response.end(PAGES[path] ?? "<!doctype html><title>Test page</title><p>Test page");
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        await use((server.address() as AddressInfo).port);
        server.close();
      },
      { scope: "worker" },
    ],
    context: async ({ sitePort }, use) => {
      const context = await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(), "nook-e2e-")), {
        channel: "chromium",
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
          "--enable-unsafe-webgpu",
          // With network on, only example.com and *.test go to the local server and the rest to the internet.
          `--host-resolver-rules=${network ? `MAP example.com 127.0.0.1:${sitePort}, MAP *.test 127.0.0.1:${sitePort}` : `MAP * 127.0.0.1:${sitePort}`}`,
        ],
        // The cloud test environment reaches the internet through a proxy.
        proxy:
          network && process.env.HTTPS_PROXY
            ? { server: process.env.HTTPS_PROXY, bypass: "example.com, *.test" }
            : undefined,
      });
      if (opensSetup) {
        // Installing Nook opens its settings at the model step. Every test waits for that page,
        // which checks it opens, and closes it, so a test's window holds only the tabs it opens.
        // A new tab can show about:blank first, so look again until it has its address.
        const setupPage = () => context.pages().find((p) => p.url().endsWith("/options.html#model"));
        await base.expect.poll(setupPage, { timeout: 10_000 }).toBeDefined();
        await setupPage()?.close();
      }
      await use(context);
      await context.close();
    },
    serviceWorker: async ({ context }, use) => {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      await use(worker);
    },
    extensionId: async ({ serviceWorker }, use) => {
      await use(new URL(serviceWorker.url()).host);
    },
  });
}

/** Nook Bench (npm run bench:build). */
export const benchTest = extensionTest("bench/.output/chrome-mv3");

/** Nook, built for tests (npm run build:e2e): the same as the store build, but with tab access granted at install. */
export const nookTest = extensionTest("extension/.output/chrome-mv3-e2e", { opensSetup: true });

/**
 * Nook with the real WebLLM engine (npm run build:smoke), for the real-model
 * smoke test. It can reach the internet, to download model weights.
 */
export const smokeTest = extensionTest("extension/.output/chrome-mv3-smoke", { network: true, opensSetup: true });

export const expect = base.expect;
