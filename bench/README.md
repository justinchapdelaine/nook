# Nook Bench

A test harness, not the Nook extension. It measures what [docs/discovery.md](../docs/discovery.md#experiments) left open, on a real GPU, from one page: experiments E1 to E12, plus a package check (E0). Nook itself is in [extension/](../extension); the bench shares its model list, and E8, E9, E11 and E12 import its shipped code, but the rest need not follow it.

## Install in Helium

1. Unzip `nook-bench-<version>-chrome.zip` into a folder you keep (Helium loads it from there).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder (the one containing `manifest.json`).
4. Pin Nook Bench from the extensions menu and click its toolbar icon. The benchmark page opens in a new tab.

Then follow the steps at the top of the page: download models, run the experiments top to bottom, and press **Copy results**. The page keeps results across reloads; **Clear results** starts over.

Downloads: Qwen3.5 2B and 0.8B (preferably both quantizations your GPU supports) and Qwen3 1.7B for the E3 baseline. To compare newer models with 2B, also Gemma 4 E2B (2.8 GB) and LFM3 1.7B (1.0 GB); see [Candidate models](#candidate-models). A bench built with Hy-MT3 1.8B also lists it, with an **Unpack** button: its files come inside the package, so it downloads nothing. The other weights come from huggingface.co and are stored in the extension's own storage; **Delete** removes them. Nothing else uses the network.

GPU memory can't be read from JavaScript, so with the toggle on, the page pauses after each model load and asks for the **Dedicated GPU memory** shown in Task Manager (Performance, GPU). Skip any reading you can't take.

## What each experiment does

| ID | Runs in | Measures |
| --- | --- | --- |
| E0 | both hosts | WebGPU adapter and features in each host; fetch, hash check and compile time of every packaged model library. No download. |
| E1 | both hosts | First and repeat load of the same model; whether each host keeps it after 5 minutes idle (and 60 for the offscreen host, optional); reload time when lost; what survives stopping the service worker by hand. |
| E2 | offscreen | Decode and prefill tokens per second; seconds per screen for three screens of article text, paragraph by paragraph, into French and Japanese. |
| E3 | offscreen | 30 translation and 20 tab grouping prompts with thinking off: reasoning text, empty replies, replies cut at the token limit, invalid JSON. 4 prompts with thinking on. Qwen3 1.7B as baseline. |
| E4 | offscreen | Load at 4K, 8K and 16K context (32K optional), GPU memory, and a filled-context check for a word hidden at the start. |
| E5 | offscreen | chrF against FLORES-200 references, English to and from ten languages, 2B and 0.8B. |
| E6 | offscreen | Marker survival for three inline marker formats (retry once at temperature 0); time per block and chrF for batches of 1, 4 and 8, with and without page context. |
| E7 | page | Tab and toolbar menus, tab groups, language detection, `publicSuffix`, closed-tab restore, optional `tabs` permission, a content script talking to the offscreen host, and the permission list. Partly manual. |
| E8 | offscreen | Tab grouping quality: the grouping prompt Nook shipped up to 0.9 and four variants on five made-up windows, several runs each. Scores agreement with an answer key, replies that check out, agreement between runs, group names and time per reply. See [Tab grouping quality](#tab-grouping-quality-e8). |
| E9 | offscreen | Inline formatting: 24 sentences with a link and bold text, through Nook's shipped page translation requests, into five languages. Compares ways of writing the tags (real HTML, as Nook sends them, Nook's own numbered tags, brackets) and wordings of the prompt's tag rule: tags kept, repaired and lost, texts sent again, words inside tags left untranslated, and chrF against plain translation. See [Inline formatting](#inline-formatting-e9). |
| E10 | offscreen | The first-load freeze: how long the browser stops drawing while a model loads, split by load step (weights to the GPU, compiling GPU programs, first and second reply), with WebLLM's own compiling and two paced ways. See [First-load freeze](#first-load-freeze-e10). |
| E11 | offscreen | Summaries: Nook's own summary code on the three E2 screens, into English, French and Japanese, and a selection. Keeps each summary with its time, bullet count and Nook's checks, to read side by side; no score. The bench host replies whole, so a reply is cut where Nook would have stopped it while streaming, and its time up to that point is estimated from the share of text kept. |
| E12 | offscreen | Tab grouping by similarity: Harrier, an embedding model packed with the bench in two sizes, finds the tabs that belong together, and 2B and 4B only name the groups. Scored as E8 is, on its windows and six new ones, and optionally next to the prompt Nook shipped up to 0.9 on the new ones. A second button tries both on this window's own tabs. See [Tab grouping by similarity](#tab-grouping-by-similarity-e12). |

All generation uses temperature 0 unless the results say otherwise. The q4f16 models run only on GPUs with `shader-f16`; the page picks q4f32 otherwise.

## How it is built

- Both hosts run the same code ([lib/host.ts](lib/host.ts)): one WebLLM engine that serves requests over a runtime port named `host:sw` or `host:offscreen`. The offscreen document relays its port to a dedicated worker, so inference stays off the document's main thread.
- The bench loads the models Nook ships, from [models/models.json](../models/models.json), plus its own extras in [models.json](models.json). Model libraries are not committed: `npm run bench:fetch:libs` downloads them into `public/model-libs/` and checks each against its pinned SHA-256, and the build packages them. Only weights are fetched at run time.
- Fixtures ship in the package: [fixtures/flores.json](fixtures/flores.json) (24 FLORES-200 devtest sentences in 11 languages, CC BY-SA 4.0, made by `scripts/make-flores-fixture.ts`), [fixtures/screens.json](fixtures/screens.json) (article text written for this), [fixtures/tabs.json](fixtures/tabs.json) (made-up tabs) and [fixtures/windows.json](fixtures/windows.json) (made-up windows with an answer key, for E8 and E12).

Three things learned while building it, which Nook's own model host builds on:

- `chrome.offscreen.createDocument` can resolve before the document's script has added its `runtime.onConnect` listener, and a port opened in that gap never reaches it. The document now sends a ready message and the service worker waits for it.
- A port opened with `runtime.connect` reaches every extension context with a listener, including the service worker. If the service worker disconnects a port meant for the offscreen document, the port closes for everyone, so it must ignore it instead. That also means a client gets no disconnect when the offscreen document closes, so it checks `runtime.getContexts` before reusing a port.
- For the same reason, a client gets no disconnect when Chrome stops the service worker in the middle of a request (seen in Helium during E1). Each host sends an "alive" message every 5 seconds per open request, and the client fails its requests after 60 seconds of silence. The heartbeat shows the host is alive, not that a request is moving: a generation stuck inside a live host would still wait forever, which has not been seen so far.

## Candidate models

[models.json](models.json) lists models to compare with the ones Nook ships, marked `candidate`: Gemma 4 E2B, LFM3 1.7B and Hy-MT3 1.8B. Qwen3.5 4B was compared here as a candidate first and now ships as Nook's larger option, so it is listed with Nook's models. E2 (speed), E3 (stability with thinking off, which shows whether a candidate still writes reasoning), E5 (translation quality), E8 (grouping), E9 (inline formatting) and E11 (summaries) each have a toggle, on by default, that also runs whichever of them are downloaded. Gemma 4 and LFM3 run exactly as the shipped models do, through the same prompts and Nook's own task code, with two differences they need:

- **Thinking.** Nook turns Qwen's thinking off with WebLLM's `enable_thinking: false`, which puts an empty `<think></think>` block at the start of the reply. Gemma 4 has no think tags and answers directly, so for it (`emptyThinkBlock: false`) the switch is left out: the block would only be stray text in its prompt. LFM3 uses the same tags as Qwen and thinks unless told not to, so it keeps the switch.
- **Sampling.** Where a task samples rather than answering greedily (summaries), each model uses its maker's recommendation: Gemma temperature 1.0 and top_p 0.95, LFM3 temperature 0.1. Both also recommend a top_k, which WebLLM doesn't offer, and LFM3 a repetition penalty of 1.1, left out to keep the request the same as Nook's.

LFM3 is in WebLLM's model list only after 0.2.89, the release Nook uses, but its model library is published beside the others and 0.2.89 loads it. Gemma 4 needs WebLLM's `model_manifest` and `buffer_size_required_bytes` fields, which the bench passes on (`manifest`, `bufferBytes`); Nook's own model host doesn't yet.

Hy-MT3 is Tencent's translation model and does nothing else (`translationOnly`), so it runs in E2, E5 and E9 only, and it is asked differently ([lib/own-prompts.ts](lib/own-prompts.ts)): Tencent's own prompt as one user message, one text per request, with Nook's tag rule in front of a text that has tags. In E9 a batch is split into those requests and put back together, so Nook's checks run on it unchanged, and only the `shipped` tags run. Nothing hosts a WebLLM build of it (`packed`): [models/hy-mt3/](../models/hy-mt3/README.md) makes one, and the bench packs it from `public/hy-mt3/` when it is there.

## Tab grouping quality (E8)

E8 measures the prompt Nook grouped tabs with up to 0.9, where the chat model did all the work ([lib/window-prompt.ts](lib/window-prompt.ts), moved here from the extension when E12's approach replaced it). It only swaps sentences in the system prompt for most variants ([lib/grouping-quality.ts](lib/grouping-quality.ts)). A variant whose sentence no longer matches the shipped prompt stops the run at once rather than quietly testing the shipped one.

- **Windows.** Five made-up windows of 18 to 25 tabs: a trip, a work project, shopping at many stores for three different purposes, streaming (one streamer followed across Twitch, Throne, Linktree, YouTube and X, a TV series, music), and a mixed window with many small topics. Each tab has a topic in the fixture; a tab with no topic fits no group.
- **Variants.** `shipped`; `plainNames` (folder-style names, never a page title, site, store or brand); `merge` (look over the groups and merge any about the same subject, person, show or activity); both together; and `perTab`, another reply format: the model gives one topic per tab, in order, exactly one per tab (the schema's length), and code groups tabs with the same topic, with "Other" for a tab that fits nothing. Its tab lines are the shipped prompt's. Their examples avoid the fixtures' own topics, so a variant can't score by echoing an example. The shipped prompt's "Lisbon trip" example does match the trip window, which flatters `shipped` there a little.
- **Runs.** Temperature 0, as Nook's first try, with the reply held to the schema. At temperature 0 the same prompt always gets the same reply, so run 1 uses the fixture's tab order and each later run a fixed shuffle (the same on every machine). Retries are not made: a reply that doesn't check out is counted.
- **Scores.** The groups are what Nook would make: groups with the same name join, and a group of one tab is not made. Agreement with the key is pair F1: over every pair of tabs, precision is the share of pairs grouped together that the key also puts together (low when unrelated tabs merge), recall the share of the key's pairs that are grouped together (low when a topic is split or left out). `f1` averages the replies that checked out, and `f1AllRuns` counts each reply that didn't as 0, so read it beside `valid`. `consistency` is the same F1 between every two runs of a window. `exactKeyGroups` counts key groups reproduced exactly. `siteNames` counts names that contain one of their tabs' site names ("Twitch streams"), and `titleCopies` names of three or more words copied from a tab title ("Staples Next-Day Shipping"); both are rough hints, so the results also list every name.

## Tab grouping by similarity (E12)

E8's scores left 2B well behind 4B, and no prompt closed the gap. E12 tried splitting the work, and Nook now ships that split, so the texts, the grouping and the names come from the extension's own code: an embedding model turns each tab's title and address into a list of numbers that is close for tabs about the same thing, plain code groups the close ones, and the chat model only names the groups.

- **Models.** Microsoft's Harrier 0.6B and 270M in WebLLM's own embedding pipeline, converted from the official weights by [models/harrier/](../models/harrier/README.md). Their files ship inside the package when they were built, so they download nothing; a package without them skips them. Each runs in its own WebLLM engine, unloaded before the next model loads.
- **Grouping.** Average linkage: the two closest groups join, over and over, until the closest two are farther apart than a cutoff ([Nook's own code](../extension/core/tasks/cluster.ts)). A tab left alone stays ungrouped. Each size has its own cutoff (0.24 for 0.6B, 0.2 for 270M), picked on E8's five windows only. `otherCutoffs` gives the scores at other cutoffs, to show how much the pick matters.
- **Windows.** E8's five, and six written afterwards (`newWindows`), with French and mixed-language tabs and many tabs that belong to no group. Read the new windows' scores first: nothing was tuned on them. Harrier's groups don't depend on tab order, so each window runs once; the shipped prompt runs as in E8.
- **Names.** The chat model names one group per request, with Nook's own naming prompt and the same length limit. Asked for all names at once, 2B gave some to the wrong group. As in Nook, groups that get the same name are joined, and `named` scores the groups after that.
- **Not covered.** Nook also adds tabs to groups that already exist, which these windows don't have.
- **Times.** `firstLoadMs` includes copying the files out of the package; `loadMs` is a repeat load. `medianMs` is grouping one window, without naming, which `medianMs` under `named` gives for each chat model.
- **This window's tabs.** The second button asks for the `tabs` permission, then groups the open web pages with each Harrier size and with the shipped prompt, one under the other on the page. It moves nothing, and the results block gets only counts and times. Run E7 first if you want both: once granted, the permission stays, and E7 checks that the browser asks for it.

## Inline formatting (E9)

E9 measures Nook's own formatting path: each fixture sentence (the FLORES sentences E6 marks with bold text and a link, sometimes nested) is laid out as a paragraph and collected by `extension/features/translate/blocks.ts`, so the tags sent are the ones Nook would send. The requests, the reply check and the tag checks are imported from `extension/core/tasks/`; batches are made as the page translator makes them, and a batch whose reply doesn't check out, or has a translation still in the source language, is sent text by text, as Nook does; a text that still fails then, or whose reply was cut at the length limit, counts as lost, as Nook keeps its original. Temperature 0, and no retries beyond those Nook makes.

- **Into** French, German, Spanish, Japanese and Chinese, from English. 2B, and 0.8B when ticked.
- **Variants.** Each sentence goes once without formatting, then with tags under each variant. Each variant is a tag rule and a way of writing the tags on the wire ([lib/tag-formats.ts](lib/tag-formats.ts)); the request's tags are rewritten into the format, and the reply's read back into Nook's own `<a1>` tags, so Nook's checks, repair and fallbacks run on it unchanged. By default: `shipped` (what Nook sends: real HTML tags, `<a id=1>…</a>` and `<b id=2>…</b>`, and a rule that says to translate the words inside a tag like every other word, with a worked example where a name keeps its tag and other words are translated inside theirs), `numbered` (Nook's rule up to 0.9.0, with its own `<a1>…</a1>` tags), `example` (the same with the worked example), `html` (the shipped format and rule without the example) and `brackets` (`[1]…[/1]`, numbers with no kind). **Also run the other tag rule wordings** adds four more wordings with `<a1>` tags: `previous` (phase 5's: keep every tag exactly as written, around the translation of its words), and three added when Gemma 4 E2B left out every tag in most sentences: `required` (the rule plus why tags matter: they mark links and bold text, so leaving one out is wrong), `notMarkup` (tags are part of the plain text, not Markdown or HTML to remove) and `check` (the rule plus a last look for every tag before replying).
- **Counts**, per variant. `kept`: the reply kept every tag, in place. `repaired`: Nook's repair step put dropped tags back around words that came through unchanged. `lost`, with `problems` by kind (missing, moved, misnested, empty). `retried`: texts sent again without tags because a dropped tag may have taken its words with it, as Nook does. `untranslatedTags` of `tagsChecked`: tags in a kept or repaired reply whose words came back exactly as sent, in English, and aren't in the reference as they are (so a name doesn't count); samples are in `untranslated`.
- **Putting tags back**, per variant, in `restore`: of the sentences that went in without tags (`sentencesLost`), how many got any tag back (`sentences`) once their tags' words were translated on their own and placed as Nook places them, and how many tags with words came back of those lost (`tagsBack` of `tagsLost`). `msPerSentence` is the extra model time per such sentence. `samples` shows where tags went, to check by eye: nothing says where a tag belongs in a translation.
- **Quality.** chrF of the sentences sent without formatting (`plain`), of the tagged replies with tags stripped (`tagged`), and of the translations as Nook places them, after any text sent again (`placed`). Times are per text. Samples of repairs and losses are in the results.

## First-load freeze (E10)

When a model first loads, the whole browser stops drawing for a few seconds, other tabs included, though WebLLM runs in a worker ([web-llm #694](https://github.com/mlc-ai/web-llm/issues/694)). E10 measures where that comes from, and whether pacing WebLLM's GPU work shortens it.

- **Stalls.** The page records when each frame starts (`requestAnimationFrame`). A gap over 50 ms between two frames is a stall. For each window the results give `stalledMs` (time inside stalls), `longestGapMs` and counts of gaps over 100 and 250 ms. `pageLongFrames` counts long animation frames on the bench page itself: when a stall has none, the page's own scripts didn't cause it. Keep the tab in front; a hidden page draws nothing, and the run warns if that happened.
- **Load steps.** The host reports when the load started and ended and when WebLLM asked for its first GPU program and got its last, on the same clock as the page, so a load splits into `weights` (the weights going to the GPU, plus setup), `compile` and `afterCompile`. `reply1` and `reply2` are two short translations right after the load; `newPipelines` counts GPU programs created during a reply.
- **Compile modes.** WebLLM asks for every GPU program at once (`stock`). `oneAtATime` lets one compile at a time, and `paced` adds 50 ms after each. Both work by wrapping `GPUDevice.prototype.createComputePipelineAsync` in the host ([lib/pipelines.ts](lib/pipelines.ts)), without patching WebLLM. Each round loads the model once per mode, and each round starts one mode later, so over three rounds every mode runs first, second and third once and a cache that warms over the run doesn't favour one mode; `modes` gives the medians.
- **Models.** 2B, and 0.8B when ticked, at the context window Nook loads them with.
- **Compile every program while loading.** Stock WebLLM compiles most of its GPU programs (80 of 89 for Qwen3.5) during the first reply, with the synchronous `createComputePipeline`, which holds up the browser's GPU process. The cause: a model library holds several GPU program modules, and WebLLM preloads only the first module's programs (9 for Qwen3.5). The bench build patches WebLLM (`build/webllm-preload-all.ts`, applied by Vite at build time; Nook builds with it always on) to keep every program module it loads and preload them all, asynchronously, during the load. **Compile every GPU program while loading** turns the patch on for the run. `pipelines.async` in each run then counts all of them (154 for Qwen3.5 in q4f16), and the first reply's `newPipelines` should drop to near zero. To test it: restart the browser, then run E10 with the box ticked.

## Commands

```sh
npm run bench:build  # fetch model libraries, then build to bench/.output/chrome-mv3
npm run bench:zip    # same, plus bench/.output/nook-bench-<version>-chrome.zip
npm test             # unit tests, beside the code in lib/ (chrF against sacreBLEU, markers, grouping checks)
npm run test:e2e     # build Nook and the bench, then load both in headless Chromium
npm run check        # Biome and TypeScript
```

The cloud test environment has no GPU (WebGPU there is SwiftShader, without `shader-f16`), so the automated bench tests cover the package check, the page, the E7 automatic checks and skipping of missing models, but no model ever loads there. E8's and E12's scoring runs in the unit tests against a fake model.
