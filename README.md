# Nook

Nook is a Chromium browser extension that adds small quality-of-life features powered by AI that runs entirely on your own machine, through WebGPU. Page content never leaves the device; the only network use is downloading model files.

Features:

- **Page translation:** translate a selection or a whole page in place, keeping links and layout, into many more languages than today's offline translators support.
- **Summaries:** a short summary of a selection or of a page's article, in your language, with long articles read in parts.
- **Tab grouping:** sort open tabs into named, coloured native tab groups, on request only.
- **Duplicate tabs:** find and close duplicate tabs, with undo.

Nook targets [Helium](https://helium.computer/) first and aims to work in other Chromium browsers. It is built to be ready for the Chrome Web Store.

## Status

All planned phases are built, and Nook is being readied for the Chrome Web Store: see [docs/CHROMEWEBSTORE.md](docs/CHROMEWEBSTORE.md) for the listing and what is left before submitting, and [PRIVACY.md](PRIVACY.md) for the privacy policy. The tab tools work with no model. Translate, Summarize and grouping by topic need three models, downloaded together, once, from the setup page: one that only translates, one that writes summaries and names tab groups, and a small one that finds related tabs. With them, Group tabs sorts tabs by topic and names the groups; without them, it groups by site. [Nook Bench](bench/README.md) measured on-device model hosting, speed and quality along the way, and ideas not built yet are in [docs/backlog.md](docs/backlog.md).

```sh
npm run build      # fetch the packaged model libraries, then build Nook to extension/.output/chrome-mv3 (load it unpacked)
npm run zip        # same, plus a zip for the store
npm test           # unit tests (DOM tests in headless Chromium)
npm run test:e2e   # build, then load Nook (with a fake model) and the bench in headless Chromium
npm run test:smoke # slow: download the real models (the 0.8B one for summaries) and use them in headless Chromium
npm run check      # Biome and TypeScript
```

See [CLAUDE.md](CLAUDE.md) for the rules that apply to all work in this repo, [docs/architecture.md](docs/architecture.md) for the current design and file layout, and [docs/discovery-brief.md](docs/discovery-brief.md) for the starting context.

## License

[MIT](LICENSE)
