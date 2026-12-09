// Renders extension/assets/icon.svg into the PNG sizes Chrome and the store
// use, under extension/public/icon/, where WXT finds them. Run it with
// `node scripts/make-icons.ts` after changing the SVG, and commit the PNGs.
// The 128 pixel icon, shown at install and in the store, has the artwork at
// 96 pixels with clear space around it, as the store's image guidelines ask;
// the toolbar sizes use the whole square.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const ROOT = join(import.meta.dirname, "..");
const svg = await readFile(join(ROOT, "extension/assets/icon.svg"), "utf8");
const browser = await chromium.launch();
try {
  for (const size of [16, 32, 48, 128]) {
    const art = size === 128 ? 96 : size;
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${art}px;height:${art}px;margin:${(size - art) / 2}px}</style>${svg}`,
    );
    await page.screenshot({ path: join(ROOT, `extension/public/icon/${size}.png`), omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
