import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";

// The icon and the toolbar badge can't read CSS, so they keep their own
// copies of Nook's colours. This keeps those copies in the palette.
const EXTENSION = join(import.meta.dirname, "../..");
const read = (path: string) => readFile(join(EXTENSION, path), "utf8");
const hexes = (text: string) => [...text.matchAll(/#[0-9a-f]{6}\b/gi)].map(([hex]) => hex.toLowerCase());

test("the icon's and the badge's colours are in the design tokens", async () => {
  const tokens = hexes(await read("core/theme/tokens.css"));
  // White is the badge's text colour, not part of the palette.
  const copies = [...hexes(await read("assets/icon.svg")), ...hexes(await read("core/badge.ts"))].filter(
    (hex) => hex !== "#ffffff",
  );
  expect(copies.length).toBeGreaterThan(0);
  for (const hex of copies) expect(tokens, `${hex} is not in tokens.css`).toContain(hex);
});
