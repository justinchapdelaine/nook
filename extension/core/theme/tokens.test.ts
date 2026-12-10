import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";

// The icon and the toolbar badge can't read CSS, so they keep their own
// copies of Nook's colours. This keeps those copies in the palette.
const EXTENSION = join(import.meta.dirname, "../..");
const read = (path: string) => readFile(join(EXTENSION, path), "utf8");
// Hex colours of any length, as six-digit lower case. Ones with alpha
// (#rgba, #rrggbbaa) are kept whole, so they never match a token.
const hexes = (text: string) =>
  [...text.matchAll(/#([0-9a-f]{3,8})\b/gi)].map(
    ([, hex = ""]) => `#${(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex).toLowerCase()}`,
  );

test("the icon's and the badge's colours are in the design tokens", async () => {
  // Colours written any other way (rgb(), names) would slip past the check below.
  for (const path of ["assets/icon.svg", "core/badge.ts"])
    expect(await read(path)).not.toMatch(/rgba?\(|hsla?\(|(fill|stroke|color)="[a-z]|"(white|black)"/i);
  const tokens = hexes(await read("core/theme/tokens.css"));
  // White is the badge's text colour, not part of the palette.
  const copies = [...hexes(await read("assets/icon.svg")), ...hexes(await read("core/badge.ts"))].filter(
    (hex) => hex !== "#ffffff",
  );
  expect(copies.length).toBeGreaterThan(0);
  for (const hex of copies) expect(tokens, `${hex} is not in tokens.css`).toContain(hex);
});
