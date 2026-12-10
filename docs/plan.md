# Implementation plan

> **Done.** All six phases are built (2026-12-10). This page is now a record of how Nook was planned and built, and why, and is not kept up to date. The current design and file layout are in [architecture.md](architecture.md); ideas not built yet are in [backlog.md](backlog.md).

2026-11-27. How Nook gets from the benchmark to a shippable extension. It builds on [discovery.md](discovery.md) and the measured numbers in [bench-results.md](bench-results.md). Rules and locked decisions stay in [CLAUDE.md](../CLAUDE.md); the design as built goes in [architecture.md](architecture.md), which each phase updates as it lands. This page is the plan, and it is edited when the plan changes.

## Where things stand

- Qwen3.5-2B runs through WebLLM in Helium at about 93 tokens per second, or 4.3 s per screen of article text. It is the default model.
- The engine lives in a dedicated worker inside an offscreen document. It survives idle time and service worker restarts, and reloads from cache in about 1 s.
- Every Helium API Nook needs works, except `chrome.tabs.detectLanguage`, which never answers. Nook detects page language itself.
- Every open decision is settled: inline formatting in phase 5 after E9, 0.8B as the light option in phase 2, and the weaker languages in phase 6. See [Open decisions](#open-decisions).

## Repo organization

One npm package, as now: one lockfile, one Biome config, one TypeScript config. The extension gets its own WXT root beside the bench. npm workspaces would add structure that two build roots don't need; they can come later if a third consumer appears.

```text
extension/                 WXT root for Nook
  entrypoints/
    background.ts          service worker: menus, commands, tabs, storage, routing
    offscreen/             hosts the engine worker
    translate.content.ts   page translator, injected on demand (not declared for all pages)
    options/               options page
  core/                    shared by all features; no feature imports another feature
    messages.ts            typed message and port contracts between contexts
    runtime/               the only code that imports WebLLM
    scheduler.ts           one GPU queue with priorities
    tasks/                 translate() and groupTabs(): prompts, output checks
    models.ts              reads models/models.json into the runtime's config
    settings.ts            typed settings in chrome.storage
  features/
    translate/             DOM translator: blocks, markers, restore, bubble, progress
    tabs/                  duplicates, rule grouping, AI grouping, undo
models/
  models.json              the product's model list (shared with the bench)
bench/                     Nook Bench, unchanged apart from where it reads models
scripts/                   fetch-model-libs.ts serves both builds
tests/                     Playwright tests for both builds
```

- **Dependency direction.** Entry points wire features to the browser. Features call `core/tasks` and never see a model. Only `core/runtime` imports WebLLM. Biome's restricted-imports rule, set per folder, enforces the last two, so a stray import fails the check rather than review.
- **Unit tests sit next to the code** (`*.test.ts`). DOM translator tests run in Vitest browser mode; pure logic (URL normalization, rules, output checks) runs in Node.
- **Scripts.** `npm run build`, `dev` and `zip` target the extension; `bench:build`, `bench:dev` and `bench:zip` target the bench. `check` and `test` cover both.

### How the bench shares model config

- `models/models.json` lists the models Nook ships, in the bench's current format: id, weights URL, packaged library and its SHA-256, `shader-f16` need, memory estimate and WebLLM overrides. Changing model stays a config change.
- The bench keeps its extra models (the Qwen3 1.7B baseline, and any candidate under test) in `bench/models.json`, which lists only those. The bench loads both lists; the extension loads only the shared one, so it never packages a bench-only library.
- `scripts/fetch-model-libs.ts` takes the list files as arguments, so each build fetches and checks only the libraries it packages.
- For now the bench keeps its own host and prompts. When the bench next runs (the marker round in phase 5), it switches to `core/runtime` and `core/tasks`, so new numbers measure the code that ships. Its own host code is then deleted.

## Phases

Each phase ends with a PR and is done when the listed things are true. The order follows the brief: the model-free foundation first, then the features in order of risk.

### 1. Foundation and model-free tab tools

- The `extension/` root builds, passes `check`, and loads in headless Chromium in a Playwright test.
- The message contracts the tab tools need exist. Nothing model-related is built yet; that waits for phase 2, the first phase that uses it.
- **Close duplicates** works with no model: URLs normalized (fragment, tracking parameters such as `utm_*`, `fbclid`, `gclid`, and a trailing slash only on the bare origin, since `/guide` and `/guide/` can be different pages), keeping the active tab, else the oldest. Canonical URLs are left for later, since reading them needs page access.
- **Group by site** works with no model, using `publicSuffix` to group tabs by registrable domain.
- **Undo last change** restores both: group moves are reversed from a saved snapshot; closed tabs come back through `sessions`, falling back to reopening by URL past its 25-entry limit. The undo record lives in `chrome.storage.session` so it survives a service worker restart.
- Entry points: toolbar icon menu (*Group tabs*, *Close duplicates*, *Undo last change*, *Settings*), the same tab actions on the tab right-click menu, and keyboard shortcuts. Each action gives brief feedback through the toolbar badge.
- `CHROMEWEBSTORE.md` starts here, with a justification for each permission this phase adds.
- `tabs` is an optional permission, requested on the first tab action. The request is the first call in the click handler, with nothing awaited before it, or Chrome drops the user gesture.

### 2. Model setup and selection translation

- The model list moves to `models/models.json` and the bench reads it from there.
- The offscreen host, engine worker, runtime and scheduler exist, with the bench's lessons built in: wait for the offscreen ready message, a heartbeat every 5 s per open request with a 60 s timeout, and only the offscreen document listening for host ports, so a closed host always disconnects its clients (this replaces the bench's `runtime.getContexts` check before reusing a port, which content scripts can't make).
- The model loads once with one context window for every task, 8K to start (a config value). Changing the window means reloading the model, so it is not set per task; E4 showed 8K costs about 0.1 GB more than 4K.
- The runtime picks the `q4f16` build when the GPU has `shader-f16` and the `q4f32` build otherwise.
- The offscreen document closes after 10 minutes idle (a setting) and reopens on demand.
- **Scheduler.** WebLLM runs one request at a time, and a running request can't be reordered. The scheduler orders the waiting queue by priority; when work the user is waiting on arrives (a selection), it cancels a running background request (a page batch) and puts that back in the queue.
- **First download**: a consent step on the options page with the download size, a progress display and the note that this is the only network use. Translation menu items open it when no model is downloaded yet.
- The options page also holds target language (default: browser UI language), model choice, site exclusions and cache management.
- **Translate selection** from the page context menu and a shortcut. The result streams into a small bubble in a closed shadow root, isolated from page styles. The text goes in as text nodes only.
- **Language detection**: `chrome.i18n.detectLanguage` on a sample of the text first, since many sites mark every page `lang="en"` whatever it says. The page's `lang` attribute is the fallback when detection isn't reliable, and otherwise the language is unknown. Detection runs when the user picks a menu item or shortcut, because that gesture is what grants access to the page. Menu labels therefore stay fixed (*Translate selection*, *Translate page*); if the page is already in the target language, Nook says so in the corner indicator instead of translating.
- A repetition guard stops a reply that repeats itself, and the token limit is sized to the input. Both answer the E3 loops.
- Quality checked by hand on real pages. Done on a French Wikipedia passage: 2B was accurate apart from one slip, while 0.8B reversed a fact and left words untranslated, which supports shipping it only with the warning. Other languages wait for readers of them.

### 3. AI tab grouping

- With no model downloaded, *Group tabs* keeps the phase 1 rule-only behaviour, so AI stays optional.
- Rules run first; one LLM request places the remaining tabs and names every group, using WebLLM's JSON schema output. Tabs are referred to by short indexes.
- The result is validated (every tab once, known indexes, non-empty names); on failure it retries once, then falls back to the rule groups.
- Done when a 20 to 50 tab window groups reliably, with undo, within the shared context window. If 50 tabs don't fit in 8K, the config value goes up for every task.
- **Built in phase 3.** Each ungrouped tab is one numbered line with its title and address, as in Chrome's and Edge's tab organizers; existing groups are named in the prompt and can be added to. A first version put each site's tabs on one line to keep them together, but in Helium 2B read such a line's number as one tab and repeated it once per tab, pulling other sites' lines into the wrong groups, and every line being a site led it to name groups after sites. Group colours come from the name, not the model. Refinements to the check above: a tab the model leaves out is not a failure (it stays put), and a tab in two groups stays in the first, since the bench saw 2B repeat a tab in 2 of 20 groupings and failing on it throws away an otherwise good answer; and the retry runs at temperature 0.7, since a second try at 0 would give the same reply. 50 tabs fit easily: at most 100 lines per request, fewer when long lines would not fit the window with room for the reply. The cloud smoke test now adds a grouping step, which, like the replies before it, needs a hardware GPU.
- **Follow-up: grouping quality bench.** In Helium, 2B groups a 16-tab window the same way each run and joins related tabs across sites, but its names lean on page titles ("Staples Next-Day Shipping") and it keeps related topics apart (Twitch and a streamer's pages). One window is too few to tune the prompt against. Next, add to Nook Bench 4 or 5 made-up windows of 15 to 25 tabs (a trip, a work project, shopping across stores, streaming, a mixed window), each with an answer key, and run the shipped prompt and a few variants several times on 2B, scoring agreement with the key, valid replies, consistency between runs and time. The model needs a hardware GPU, so it runs in Helium. **Built as E8 in Nook Bench** ([bench/README.md](../bench/README.md#tab-grouping-quality-e8)): five windows of 18 to 25 tabs, the shipped prompt and three variants (folder-style names, merging related groups, and both), three or five runs each; results are in [bench-results.md](bench-results.md#tab-grouping-quality-e8): rewording the prompt made no difference, and a reply format with one topic per tab was much worse, so the shipped prompt and format stay. 2B splits topics and depends on tab order; ideas not yet tried are naming the topics first and then assigning each tab one of them (two requests, or one schema), and a worked example in the prompt. E8 can measure either.

### 4. Full-page translation, plain text

- Blocks (paragraphs, headings, list items, cells) are collected, skipping code, form fields and editable areas. A block is skipped as already translated only when detection on it is reliable, since short text often isn't.
- Visible blocks are queued first and the rest follow by distance from the viewport, through the scheduler's priorities. Short blocks go in batches of 4, as a JSON array of fixed length (E6). Long blocks are split into sentences.
- Progress: blocks being translated pulse gently, then cross-fade; reduced motion gets a static dim. A small corner indicator shows progress and offers cancel.
- **Show original** swaps the original text back into the original nodes, instantly. A `MutationObserver` picks up blocks a page adds or re-renders.
- In this phase every block is translated as plain text: a block with inline formatting keeps its nodes, but their text is emptied and the translation goes into one new text node placed directly in the block, outside any bold, italic or link wrapper, so the whole block doesn't turn bold or clickable. Links in such blocks stop working until phase 5. Show original removes the added node and puts the original text back.
- Translate selection moves to the same splitting: a selection of several paragraphs is sent one paragraph at a time and streamed into the bubble in order. Until then the whole selection goes in one request, and 0.8B often merges its paragraphs.
- Done when articles, docs and one dynamic site translate and restore cleanly.
- **Built in phase 4** ([architecture.md](architecture.md#translate-page)). *Translate page* is on the page's and the toolbar icon's menus, with a shortcut the user sets, since Chrome takes only four suggested keys; picked again, it shows the original. The translator keeps its own queue, so the order follows scrolling, with two requests out at once. Batches carry up to 4 texts and 1,200 characters; blocks over 400 characters are cut into pieces of whole sentences. A batch reply that doesn't check out is not retried as a batch, but sent text by text. The pulse uses the Web Animations API, so nothing is added to the page's styles. Translations are cached for the page. Frames and a page's own shadow roots are not translated yet. The selection split is the same for every model, so changing model stays a config change. The DOM tests run in Vitest browser mode from this phase. Quality and speed on real pages need a real GPU, in Helium.

### 5. Inline formatting

- A short bench round on the real `core/tasks` code tests the candidates in [Inline formatting](#inline-formatting) and picks one.
- The chosen approach replaces the plain-text path for blocks with inline formatting and links. Validation and the fallback stay.
- **Built in phase 5** ([architecture.md](architecture.md#translate-page)). Formatted blocks go in the existing batches with XML-style tags (`<a1>` for a link, `<b2>` for other formatting); a translation that keeps them goes back into the same elements, so links work. A reply that drops a tag around words that stayed the same gets it put back (candidate 3); anything else falls back to plain text (candidate 1). Tags must keep their order, since only text changes and elements never move: moving the page's elements would make restoring and frameworks' re-renders fragile. The bench round is E9 ([bench/README.md](../bench/README.md#inline-formatting-e9)). Like E8, it imports the shipped request, reply check and tag checks rather than moving the bench onto `core/runtime`, which stays for a later round that needs it. It also measures candidate 2 (separate runs after a lost tag) for comparison; runs ship only if E9 shows they are worth a second request. They are not: see the decision below.

### 6. Polish and store readiness

- Smooth model download, settings and errors (no WebGPU, too little GPU memory).
- `CHROMEWEBSTORE.md` completed with the privacy statement and listing text, and a pass of the store review checklist.
- Per-site auto-translate (with optional host permissions per site) and near-duplicates fit here or later.
- **Built in phase 6.** Load failures are named (out of GPU memory, disk full, network) and explained with what to do next, the lighter model being suggested from config when the GPU runs out of memory; a download checks disk space before it starts, and the settings page offers it again after a failure; a new install opens the settings page at the model step; Nook has its own icon; `CHROMEWEBSTORE.md` has the listing text, disclosure answers and a pass of the review checklist, and [PRIVACY.md](../PRIVACY.md) is the policy. Still needed before submitting: screenshots taken on a machine with a GPU, and a contact email on the developer account. Per-site auto-translate and near-duplicates are left for later. So is an idea from the first real run on French Wikipedia: short labels such as "Couleur (bêta)" are translated alone and come out wrong ("Blue") or untranslated, so a later version could send them with the text around them, measured in the bench first. The first release stays simple on purpose. Tab access stays optional, asked on first use: it keeps the browsing history warning off the install prompt.

## Permissions

| Permission | Needed for | Phase |
| --- | --- | --- |
| `contextMenus` | Toolbar, tab and page menus | 1 |
| `activeTab`, `scripting` | Running the translator in the current tab after a user gesture | 2 |
| `storage` | Settings and the undo record | 1 |
| `offscreen`, `unlimitedStorage` | The engine's home, and keeping weights from eviction | 2 |
| `tabGroups`, `sessions`, `publicSuffix` | Grouping, restoring closed tabs, grouping by site | 1 |
| `tabs` (optional) | Reading tab URLs and titles for duplicates and grouping | 1 |

No host permissions at install. The manifest keeps `'wasm-unsafe-eval'` in the extension page CSP. `CHROMEWEBSTORE.md` starts in phase 1, and each PR that adds a permission adds its plain-language justification there, so the store listing never has to catch up.

## Open decisions

### Inline formatting

How inline formatting and links survive full-page translation. E6: XML-style tags (`<b1>…</b1>`) kept quality but lost markers in about 4 sentences of 10; separate runs as a JSON array never lost formatting but scored much worse (chrF 36.9 against 51.9). Candidates for the phase 5 bench round:

1. Tags first, with plain text (formatting dropped) as the fallback.
2. Tags first, with separate runs as the fallback.
3. Tags, then a repair pass that puts missing markers back around the words they wrapped, by matching against the source.

**Decided in phase 5:** 3, then 1: tags, a repair for tags around unchanged words, and plain text otherwise. E9 ([bench-results.md](bench-results.md#inline-formatting-e9)) confirmed it: on 2B, tags cost 0.5 to 3 chrF and kept formatting in 43 of 72 French, German and Spanish sentences, but almost none in Japanese and Chinese. Runs as the fallback brought formatting back at a large cost in quality (French chrF 64 to 53, Japanese 29 to 9) and a second request, so they don't ship. After phase 5, a reply that may have lost words along with a dropped tag is translated again without tags rather than stripped, and the prompt says the words inside a tag are translated too; E9 compares that wording with the old one and with a worked example. A translation that still loses its tags then gets them put back, Wikipedia-style: each tag's words are translated alone and looked for in the translation (E9 counts how many come back). Idea for later: putting back a closing tag the model left out.

### Weak languages

English into Japanese and Chinese scores about 31 chrF, partly because chrF counts characters; Swahili is not usable from either model. Model choice is config, so fixing this means testing a model, not changing code. Candidates: Qwen3.5-4B (about 3.9 GB of GPU memory, in the catalogue), Gemma 4 E2B, and TranslateGemma 4B as a custom build.

**Decided in phase 6:** ship 2B and say so: the settings page and the store listing name Japanese, Chinese and Tagalog as noticeably weaker. Owner decision. A better model for them stays a config change, tested in the bench first, whenever one is worth it; Qwen3.5-4B would need about 3.9 GB of GPU memory, which rules out many machines.

### Whether to offer 0.8B

0.8B is weaker in every pair (mean chrF 32.6 against 40.9 out of English) and no faster per screen, because it writes longer output. Its only case is a machine with too little GPU memory for 2B, and the rough readings did not show a clear memory saving. Options: don't ship it, or ship it as a light option with a quality warning. Shipping it only for tab grouping is ruled out: in E8 it put nearly every tab of a window in one group ([bench-results.md](bench-results.md#tab-grouping-quality-e8)). When 0.8B is chosen it still groups tabs by topic, with weaker results. It stays like this on purpose: features behave the same for every model, so changing model remains a config change. Owner decision. A new candidate model is checked with E8 instead.

**Decided in phase 2:** ship it as the light option, with a note on the settings page that it translates noticeably worse. CLAUDE.md stays as it is. Dropping it later is a change to `models/models.json` and makes the package about 14 MB smaller.

## Testing

- `npm run check` and `npm test` on every PR, and the Playwright suite against the built extension in headless Chromium 158. Most task tests use a fake runtime that returns scripted replies, which is fast and also covers the fallbacks.
- **Real-model smoke test in the cloud.** Headless Chromium there has a software WebGPU adapter (SwiftShader) with no `shader-f16`, so it can run the `q4f32` builds but not `q4f16`. A small, separate Playwright suite loads Qwen3.5-0.8B `q4f32` in the offscreen host and runs a handful of short prompts: one sentence translated, a few tabs grouped with JSON output, a cancel mid-reply. It checks that the real model, runtime, prompts and output checks work end to end, not speed or quality. It is slow, so it runs on demand (`npm run test:smoke`) rather than on every PR, and it skips itself when the weights can't be downloaded. Phase 2 covers translation and the cancel; grouping joins it in phase 3. **Found in phase 2:** in the cloud the download and load work, but the first reply fails after about 110 s with the GPU device lost ("A valid external Instance reference no longer exists"). Nook Bench's own host fails the same way, with a 1K window and with the GPU watchdog off, so it is SwiftShader, not Nook's code. The suite therefore needs a machine with a real GPU: on a software adapter it checks the download and load, then skips the replies. The cloud environment allows `huggingface.co` and its download host `us.aws.cdn.hf.co` for this.
- Speed, memory, quality and the `q4f16` builds need a real GPU: a manual run in Helium on the owner's machine, with the steps in the PR, or a bench build for numbers.
