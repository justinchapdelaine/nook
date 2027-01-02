# Nook Bench results

The first full run of [Nook Bench](../bench/README.md) on the owner's machine, 2026-11-26. It answers most of the open questions in [discovery.md](discovery.md#open-questions). The raw results block is not kept in the repo; the numbers below are copied from it.

**Machine:** Windows, 14 cores, 32 GB RAM, NVIDIA Blackwell GPU (WebGPU adapter with `shader-f16`, 2 GB max buffer). The browser reports itself as Chrome 158.0.8127.88. All models were the `q4f16` builds, run with temperature 0 and thinking off unless noted.

GPU memory was read by hand from Task Manager, which shows the total in use. The figures below subtract what other programs were using: about 1.6 GB, or the 1.4 GB recorded at the start of E4 for that experiment. They are rough. The same 0.8B model read as about 1.3 GB in E1 and about 0.3 GB in E2, so a single reading can be off by a gigabyte. WebLLM's own estimates are 2.2 GB for 2B and 1.6 GB for 0.8B.

## Decisions this supports

- **Host the engine in an offscreen document, in a dedicated worker.** The service worker lost the model every time it was left alone, and once it was stopped in the middle of a reply. Now recorded in [architecture.md](architecture.md).
- **Qwen3.5-2B is the default model.** It beats 0.8B on quality in every language pair, and is faster per screen because 0.8B writes more. Keep 0.8B only as the light option for machines with little VRAM.
- **Tab grouping should use constrained JSON output.** Even without it, 2B produced valid groups 18 times out of 20.
- **Inline formatting is sent as XML-style tags, and a reply that loses them goes in as plain text.** Separate runs as the fallback cost too much quality. See [Inline formatting](#inline-formatting-e9).

## Model download (one-time)

| Model | Download |
| --- | --- |
| Qwen3.5-2B | 50 s |
| Qwen3.5-0.8B | 20 s |
| Qwen3-1.7B | 44 s |

All five packaged `model_lib` files passed their SHA-256 check and compiled in about 3 ms each (E0).

## Hosting (E1)

Measured with 0.8B, loaded from cache.

| | Offscreen document | Service worker |
| --- | --- | --- |
| Load from cache | 0.9 to 1.2 s | 0.9 to 1.0 s |
| After 5 minutes idle | Model still loaded | Worker restarted, model gone; reload took 1.3 s |
| After stopping the service worker by hand | Model still loaded, first reply in 0.37 s | Restarted |

In the first run the service worker stopped in the middle of a short reply, and the page never heard about it. Opening the offscreen document took 9 ms. The first reply in a fresh offscreen document was slow (1.4 s to the first token, 2.3 s total) while the GPU shaders compiled; later replies took about 0.2 s.

## Speed (E2)

Offscreen host. A screen is one of three fixture articles of five paragraphs, translated into French and into Japanese.

| Model | Decode | Prefill | Seconds per screen | GPU memory (rough) |
| --- | --- | --- | --- | --- |
| Qwen3.5-2B | 93 tokens/s | 1,315 tokens/s | 4.3 s | 0.9 GB |
| Qwen3.5-0.8B | 100 tokens/s | 1,758 tokens/s | 6.3 s | 0.3 GB |

0.8B decodes barely faster than 2B on this GPU, and it often writes longer, looser output (one Japanese screen ran to 1,214 tokens against about 300 for 2B), so it ends up slower per screen.

## Stability (E3)

30 translations and 20 tab groupings per model, with grouping deliberately run without constrained output.

| Model | Translations stuck repeating | Valid tab groups |
| --- | --- | --- |
| Qwen3.5-2B | 1 of 30 | 18 of 20 (2 put a tab in two groups) |
| Qwen3.5-0.8B | 4 of 30 | 13 of 20 |
| Qwen3-1.7B | 3 of 30 | 5 of 20 (mostly broken JSON) |

- Turning thinking off works: no reasoning text appeared in any reply once the empty `<think></think>` prefix is removed.
- The failures are loops: the model repeats one word until it hits the token limit, mostly in Swahili and Tagalog. The real extension needs a repetition guard and a token limit sized to the input.
- With thinking on, all three models returned an empty `<think>` block for these short prompts. The harness counted that as reasoning; that is fixed for the next run.

## Context (E4)

Qwen3.5-2B, with a fact hidden in the middle of the prompt.

| Context window | Prompt | Found the fact | Time to first token | GPU memory (rough) |
| --- | --- | --- | --- | --- |
| 4K | 2,065 tokens | Yes | 1.8 s | 1.2 GB |
| 8K | 4,094 tokens | Yes | 3.5 s | 1.3 GB |
| 16K | 8,085 tokens | Yes | 7.5 s | 1.4 GB |

A bigger window costs little memory (about 0.1 GB per step) and prefill stays near 1,100 tokens/s, so the window can be set by what the task needs. Long prompts are what cost time.

## Quality (E5)

chrF on 10 FLORES-200 sentences per pair (higher is better).

| Pair | 2B | 0.8B | | Pair | 2B | 0.8B |
| --- | --- | --- | --- | --- | --- | --- |
| eng-fra | 61.4 | 53.1 | | fra-eng | 61.5 | 53.3 |
| eng-deu | 48.4 | 46.7 | | deu-eng | 53.7 | 45.6 |
| eng-spa | 50.1 | 46.1 | | spa-eng | 52.2 | 46.6 |
| eng-vie | 51.6 | 41.3 | | vie-eng | 52.4 | 42.1 |
| eng-ukr | 43.3 | 34.0 | | ukr-eng | 51.2 | 46.1 |
| eng-pol | 40.5 | 32.8 | | pol-eng | 51.5 | 45.3 |
| eng-tgl | 37.0 | 20.8 | | tgl-eng | 45.1 | 27.3 |
| eng-jpn | 31.2 | 17.5 | | jpn-eng | 47.8 | 45.0 |
| eng-zho | 31.0 | 25.6 | | zho-eng | 49.0 | 47.5 |
| eng-swh | 14.6 | 7.7 | | swh-eng | 31.3 | 18.5 |
| **Mean** | **40.9** | **32.6** | | **Mean** | **49.6** | **41.7** |

Translating into English is better than translating out of it. Japanese and Chinese score low partly because chrF counts characters, but Swahili output from both models is not usable. A translation-tuned model (see [Candidate models](discovery.md#candidate-models)) is worth testing for the weaker languages later.

## Markers and batching (E6)

Qwen3.5-2B, 36 sentences with inline formatting, into French, German and Japanese. A failed sentence is retried once.

| Format | Sentences that kept their formatting | chrF | Time per sentence |
| --- | --- | --- | --- |
| XML-style tags (`<b1>…</b1>`) | 21 of 36 | 51.9 | 0.9 s |
| Numbered brackets (`[1]…[/1]`) | 14 of 36 | 49.7 | 1.3 s |
| Separate runs as a JSON array | 36 of 36 | 36.9 | 0.9 s |

The JSON-array format never loses formatting but translates noticeably worse, because each run is translated without the rest of its sentence. XML-style tags keep the quality but drop markers in about 4 sentences out of 10, usually by leaving them out. A likely direction is tags first, with plain text (formatting dropped) or runs as the fallback; that needs its own test.

Batching plain blocks as a JSON array, into French:

| Batch size | Time per block | chrF |
| --- | --- | --- |
| 1 | 0.55 s | 64.8 |
| 4 | 0.47 s | 66.1 |
| 8 | 0.47 s | 65.2 |

Batches of 4 save about 15% with no quality loss and no blocks mapped back to the wrong element. Adding the page title and previous block as context made no clear difference. Japanese results were noisier (chrF 26 to 38), and with context one batch in each size came back with blocks that did not map to their elements.

## Helium APIs and permissions (E7)

- All four context menu items registered and fired, including two items on the tab right-click menu, which showed up as expected.
- Requesting the optional `tabs` permission from a toolbar menu click worked. The prompt read "Read your browsing history".
- The extension page lists "Read your browsing history on all your signed-in devices" and "View and manage your tab groups" as its permissions.
- A content script reached the offscreen document directly; a status request took 1.8 ms.
- `chrome.tabs.detectLanguage` never answers in Helium: the call was still pending after 20 seconds. In headless Chromium 158 the same call returns `fr` for the French test tab within a second, so this is Helium's doing. Nook should work out a page's language itself, from the page's `lang` attribute and `chrome.i18n.detectLanguage` on a sample of its text.
- `chrome.i18n.detectLanguage` works in Helium and identified all eleven test languages correctly, each as reliable (Tagalog is reported as `fil`).
- Tab groups work: three tabs grouped, named "Nook test" and coloured blue, and the group showed in the tab strip.
- `publicSuffix` works: `news.bbc.co.uk` gives `bbc.co.uk`, `foo.github.io` stays whole, `localhost` gives nothing.
- Closing a tab and restoring it through `sessions` worked, and the closed tab's URL was visible.
- The UI language reads as `en-GB`.
- The console showed only the expected warning that `powerPreference` is ignored on Windows.

## Tab grouping quality (E8)

Run 2026-11-29 on the same machine with bench 0.1.5, and again with 0.1.7 to add the per-tab format: five made-up windows of 18 to 25 tabs, three runs each (the second and third with the tabs shuffled), at temperature 0. How E8 works and what each score means is in [bench/README.md](../bench/README.md#tab-grouping-quality-e8).

| Model, prompt | Pair F1 | Precision | Recall | Between runs | Checked out | Median time | Median tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2B, shipped | 0.45 | 0.66 | 0.43 | 0.26 | 14/15 | 5.4 s | 279 |
| 2B, plainNames | 0.40 | 0.67 | 0.34 | 0.33 | 14/15 | 4.8 s | 333 |
| 2B, merge | 0.43 | 0.68 | 0.38 | 0.27 | 14/15 | 2.2 s | 136 |
| 2B, both | 0.41 | 0.61 | 0.43 | 0.24 | 15/15 | 3.0 s | 210 |
| 2B, perTab | 0.04 | 0.31 | 0.04 | 0.40 | 15/15 | 1.8 s | 71 |
| 0.8B, shipped | 0.39 | 0.35 | 0.64 | 0.49 | 15/15 | 1.0 s | 50 |
| 0.8B, perTab | 0.24 | 0.20 | 0.40 | 0.45 | 15/15 | 1.6 s | 73 |

- **Wording is not the lever.** The three variants score within noise of the shipped prompt, which is slightly best. Asking for folder-style names did not stop names after stores and platforms ("Staples.ca", "IKEA CA", "Twitch", "YouTube"), and asking to merge related groups did not merge them.
- **2B splits topics and leaves tabs out.** What it groups is mostly right (precision about two thirds), but it finds well under half of the pairs that belong together: the trip becomes flights, hotels and guides; most of the shopping window stays ungrouped; the streamer's pages split by platform.
- **The answer depends on tab order.** Runs of one window in a different order agree only about 0.3, so the same window grouped the same way in Helium because its order didn't change.
- **One reply in fifteen ran to the token limit** by repeating tab numbers (`1, 21, 22, 21, 22, …`), which the schema's caps allow up to the tab count per group.
- **Replies are longer than they need to be.** 2B often spreads the JSON over indented lines; the shipped prompt's median is 279 tokens and 5.4 s.
- **One topic per tab is much worse.** Every reply checked out, but 2B marked nearly every tab "Other" (no groups at all in 9 of 15 runs), and 0.8B wrote topics in a repeating cycle unrelated to the tabs ("Education: 1 17", "Politics: 2 18", …). Writing tab 1's topic before reading the rest seems to leave a small model nothing to group against. The shipped format, where the model names groups and lists their tabs, stays.
- **The numbers repeat exactly.** The second run gave the same scores for the four shared prompts, so a single run per prompt is enough to compare them on this machine.
- **0.8B is not fit for grouping.** It puts nearly every tab of a window in one group ("Shopping", "Education"), hence its high recall and low precision. This settles the plan's question of shipping 0.8B for tab grouping only: it should not be.

## Inline formatting (E9)

Run 2026-12-03 on the same machine with bench 0.1.9: 24 FLORES sentences, each with a bold span and a link (sometimes nested), collected and sent as Nook's page translation sends them, from English at temperature 0. How E9 works is in [bench/README.md](../bench/README.md#inline-formatting-e9). "Kept" counts sentences whose reply kept every tag in place; "runs fixed" counts, of the rest, how many a second request as separate runs brought back formatted. chrF is of the same sentences sent without formatting (plain), of the tagged replies with the tags taken out (tagged), and with the runs replies in place of the lost ones (then runs).

| Model, into | Kept | Repaired | Runs fixed | chrF plain | chrF tagged | chrF then runs | Time per text, plain / tagged |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2B, French | 16/24 | 0 | 8/8 | 65.3 | 64.0 | 52.8 | 0.46 / 1.02 s |
| 2B, German | 13/24 | 0 | 10/11 | 50.1 | 49.6 | 48.9 | 0.43 / 0.65 s |
| 2B, Spanish | 14/24 | 0 | 10/10 | 51.8 | 48.9 | 43.3 | 0.43 / 0.64 s |
| 2B, Japanese | 0/24 | 0 | 24/24 | 30.6 | 29.2 | 8.7 | 0.93 / 1.04 s |
| 2B, Chinese | 5/24 | 0 | 17/19 | 30.9 | 29.1 | 24.9 | 0.42 / 1.28 s |
| 0.8B, French | 5/24 | 0 | 18/19 | 58.4 | 55.8 | 40.6 | 0.48 / 0.69 s |
| 0.8B, German | 7/24 | 1 | 17/17 | 47.9 | 43.8 | 32.6 | 0.46 / 0.65 s |
| 0.8B, Spanish | 7/24 | 0 | 16/17 | 47.2 | 45.7 | 36.3 | 0.52 / 0.82 s |
| 0.8B, Japanese | 5/24 | 0 | 11/19 | 26.3 | 19.6 | 12.3 | 0.55 / 2.41 s |
| 0.8B, Chinese | 4/24 | 0 | 17/20 | 25.2 | 22.1 | 14.8 | 0.41 / 0.70 s |

- **Tags cost little quality.** On 2B, the tagged replies with their tags taken out score 0.5 to 3 chrF below plain translation. 0.8B loses a little more (1.4 to 7).
- **2B keeps formatting in most European sentences, and almost none in Japanese and Chinese.** 43 of 72 French, German and Spanish sentences kept every tag. Into Japanese it dropped every tag in all 24; into Chinese it kept 5. Losses into European languages are mostly a closing tag left out (17 of 29), the tag then running to the end of the sentence; into Japanese and Chinese, the tags are simply left out. 0.8B mostly writes a tag twice.
- **Separate runs bring formatting back but spoil the translation.** A second request as runs fixed nearly every lost sentence, but each run is translated without the rest of its sentence, so the result scores far worse than plain text: French 64 down to 53, Japanese 29 down to 9. It also takes a second request, about 0.7 to 1 s more on 2B for each such sentence. Losing a link is better than a garbled sentence, so runs are not the fallback.
- **The repair step rarely fires here.** It put tags back in 1 sentence of 240. It only places tags around words that come through unchanged, such as names and numbers, and the fixture spans are mostly ordinary words cut mid-phrase ("said, "Right", "diabetic," he"). Real links more often surround a name or a whole phrase, so it stays: it is small, and safe when it does nothing.
- **Tagged texts take longer**: 1.1 to 3 times as long as the same text plain on 2B, more than the tags' few tokens explain. Most blocks on a page have no formatting, so a page slows down far less, but it is worth a look in a later round.
- **The fixtures are hard on purpose.** E6 places its spans at random word boundaries, so many cut across a phrase in a way a page rarely does, and word order between languages can't keep them. Real pages should keep more of their formatting than this.

**Decision:** tags, then the repair step, then plain text, as built in phase 5. Japanese and Chinese mostly fall back to plain text with 2B; that is the model's limit, not something to work around per language, and a stronger model in config would lift it. Ideas not yet tried: a worked example in the prompt, and putting back a closing tag the model left out when the words it should end at can be found.

### Tag rule wording (E9, bench 0.1.10)

Run 2026-12-08 on the same machine, after a link was seen coming back half translated ("Africa du Nord") and words vanishing with a dropped tag. E9 now sends each sentence under three wordings of the prompt's tag rule: `previous` (keep every tag exactly as written, around the translation of its words), `shipped` (translate the words inside a tag like every other word; copy the tags exactly) and `example` (shipped plus an example with a name and ordinary words). "Sent again" counts texts Nook translated again without tags because a dropped tag may have taken its words; chrF is of the translations as Nook places them.

| 2B into | Kept: previous / shipped / example | Sent again (shipped) | chrF plain | chrF placed: previous / shipped / example |
| --- | --- | --- | --- | --- |
| French | 16 / 17 / 14 | 0 | 65.3 | 64.0 / 61.2 / 63.2 |
| German | 13 / 13 / 11 | 4 | 50.0 | 50.6 / 49.8 / 50.2 |
| Spanish | 14 / 16 / 16 | 2 | 49.0 | 48.7 / 48.1 / 48.0 |
| Japanese | 0 / 7 / 6 | 6 | 30.6 | 29.2 / 28.3 / 29.9 |
| Chinese | 5 / 7 / 4 | 4 | 29.7 | 26.3 / 27.2 / 29.6 |

- **The shipped wording keeps the most formatting**: 60 of 120 sentences on 2B, against 48 for the previous wording and 51 with the example. Japanese goes from 0 to 7.
- **Quality is about the same.** chrF moves by about a point either way between wordings, within the noise of 24 sentences; the example is not clearly better and keeps fewer tags.
- **Words left untranslated inside tags are rare here under every wording** (1 or 2 of about 30 tags), because the fixture spans are ordinary words cut mid-phrase, not names or link phrases. E9 can't show the half-translated links seen on real pages; a page test has to.
- **Sending again without tags fires on about 1 sentence in 8** on 2B (16 of 120), one short extra request each.
- 0.8B keeps few tags under any wording (2 to 11 of 24), as before.

**Decision:** the shipped wording stays, and so does sending a text again when a tag may have taken its words.

### Putting lost links back (E9, bench 0.1.11)

Run 2026-12-09 on the same machine. Kept counts and chrF came out the same as above, since replies are at temperature 0. For each sentence whose reply lost its tags, E9 now translates each tag's words on their own and puts the tag back where that translation occurs once in the sentence, as Nook does on a page.

| Shipped wording | Sentences that lost tags | Sentences with a tag put back | Tags put back | Extra time per such sentence |
| --- | --- | --- | --- | --- |
| 2B | 55 | 16 | 19 of 110 | about 0.25 s |
| 0.8B | 87 | 32 | 37 of 174 | about 0.3 s |

- **Few fixture tags come back** (17% on 2B), and fewest in German and Spanish (1 each). The fixture's tags are cut mid-phrase ("succeeding Henry", "movie, featuring"), and such a fragment translated alone rarely matches the words the full sentence uses. Real links are mostly names and noun phrases, which match far more often.
- **On a real page it does much better.** On the French Wikipedia front page most links came back: names, places and phrases such as "Orsay Museum". Links still lost were dates written another way alone ("November 21" against "21 November"), words that occur twice in a sentence, and phrases the sentence translated differently.
- A tag that can't be placed never changes the text, so quality (chrF) is the same.

**Decision:** putting links back ships. Its cost is one short request per text that lost its tags, after the page text is in.

## First-load freeze (E10)

Run 2026-12-16 on the same machine with bench 0.1.15 in Helium (it reports itself as Chrome 159.0.8154.58), with the 2B and 0.8B `q4f16` builds at Nook's 8K context window, 3 rounds of each compile mode. How E10 works is in [bench/README.md](../bench/README.md#first-load-freeze-e10). The display ran at 120 Hz (8.3 ms frames).

| Model | Load (median) | GPU programs at load | First reply: programs built, first word | Second reply: first word |
| --- | --- | --- | --- | --- |
| 2B | 1.8 s | 9, in 10 to 18 ms | 80; 7.7 s in the very first run, 0.2 s after | 0.08 s |
| 0.8B | 1.0 s | 9, in 20 to 32 ms | 80; 1.2 s in its first run, 0.18 s after | 0.06 s |

- **The bench page never stalled in this run.** Across 18 loads and 36 replies, no gap between frames passed 33 ms, not even during the cold first reply that took 7.7 s. The second run, below, did catch the freeze.
- **WebLLM builds almost all its GPU programs during the first reply, not while loading.** Loading asks for 9; the first reply after each load builds 80 more, and the second none.
- **The first reply in a fresh browser is the slow one.** It took 7.7 s to its first word. Every later first reply, after an unload and reload, took 0.2 s: the browser keeps compiled programs until it closes. This matches the freeze being seen on first use.
- **Pacing the compiles at load does nothing useful.** There are only 9 programs then, and they take under 35 ms all at once. Pacing them only made the load 0.4 s longer.

### Second run, straight after a browser restart (bench 0.1.16)

Same machine and browser, run first thing after restarting Helium.

- **The freeze is the first reply on a cold browser, and this time the page caught it.** The very first reply on 2B took 7.8 s to its first word, and the page drew almost nothing for 8.4 s of its 9.5 s (longest gap 5.5 s). 0.8B's first reply, right after, stalled 1.6 s. Every other reply, and every load, stalled under 0.11 s. The first run had the same 7.7 s wait with no stall, so the freeze doesn't happen every time; why is not known.
- **The page's own frames were long while it froze** (8.2 s of long animation frames), though the page runs no model code: the whole browser was held up, not the worker.
- **Where the 80 programs come from.** WebLLM compiles the 9 programs its model library lists ahead of time with the asynchronous WebGPU call. The other 80 are compiled the first time the model needs them, inside the reply, with the synchronous call (`createComputePipeline`, through the library's `WebGPUCreateShader` hook). A synchronous compile blocks the browser's GPU process until it finishes, which every tab draws through. That fits a cold first reply freezing the browser and a warm one not.
- **The browser keeps compiled programs until it closes**, so the freeze comes back after each restart.

### Compiling every program while loading (bench 0.1.18)

Why only 9 load early: a model library holds several GPU program modules, and WebLLM compiles ahead only the first module's programs. Bench 0.1.18 patches WebLLM at build time to compile every module's programs during the load, with the asynchronous call (`build/webllm-patches.ts`, which Nook now builds with too). Same machine and browser, run first thing after restarting Helium, with the patch on.

- **The freeze is gone.** On the cold first load of 2B, all 154 programs compiled during the load in 5.2 s, and the page stalled only 233 ms of it (longest gap 133 ms): a brief stutter, no freeze. The first reply then built no programs, took 0.18 s to its first word and never stalled. Before, that reply took 7.8 s and froze the browser for 8.4 s.
- **Every later load and reply was smooth.** Across 18 loads, no gap passed 133 ms, and no reply stalled or built a program. Warm loads compiled all 154 in about 60 ms, since the browser keeps them.
- **The cost is a cold load about 5 s longer** (7.2 s against about 2 s warm), once per browser session, spent in the background with the page still drawing. It compiles more programs than one reply needs (154 against 89), which is harmless.
- **Pacing still doesn't help.** One at a time matched all at once; a pause after each made every load 8 s longer.

## Newer models against 2B (bench 0.1.22)

Run 2026-12-20 on the same machine in Helium, with the `q4f16` builds of Qwen3.5-2B, Gemma 4 E2B and LFM3 1.7B, the two newer models WebLLM offered then. How the candidates run is in [bench/README.md](../bench/README.md#candidate-models). E2, E3, E5 (10 sentences per pair), E8 (3 runs per window), E9 and E11 ran; GPU memory was not read, so the memory figures are WebLLM's estimates. LFM3 1.7B is LiquidAI's agent model, which thinks by default; its general chat model without reasoning, LFM3-Omni-2B, had no WebLLM build yet.

| | Qwen3.5-2B | Gemma 4 E2B | LFM3 1.7B |
| --- | --- | --- | --- |
| Download, GPU memory (estimate) | 1.1 GB, 2.2 GB | 2.8 GB, 3.4 GB | 1.0 GB, 2.3 GB |
| Load (warm) | 2.1 s | 4.5 s | 1.9 s |
| Decode, prefill (tokens/s) | 83, 1307 | 54, 510 | 97, 1775 |
| First word on a long prompt | 0.6 s | 1.6 s | 0.6 s |
| One screen of page text, paragraph by paragraph (E2) | 4.7 s | 6.9 s | 5.8 s |
| Translation chrF, mean of 20 pairs (E5) | 45.2 | **55.6** | 43.8 |
| Grouping pair F1, shipped prompt (E8) | 0.45 | **0.58** | 0.38 |
| Grouping agreement between runs (E8) | 0.26 | **0.54** | 0.26 |
| Sentences keeping their tags, shipped rule (E9) | **60 of 120** | 21 of 120 | 10 of 120 |
| Thinking-off replies with reasoning (E3) | 0 of 50 | 0 of 50 | 20 of 50 |

- **Gemma 4 E2B translates much better.** It beats 2B in 19 of 20 pairs, most of all where 2B is weakest: English to Tagalog 67 against 37, to Swahili 62 against 15, to Japanese 41 against 31, to Ukrainian 57 against 43. English to Chinese is the exception (28 against 31). E9's chrF agrees: French 70 against 61, Japanese 42 against 28.
- **It groups tabs better and more steadily.** Precision 0.91 against 0.66: it rarely puts unrelated tabs together, and names fewer groups after a site. Recall is no better (0.45 against 0.43), so it splits topics as often. All 15 replies checked out. Without the schema (E3) it wraps every reply in a Markdown code fence; Nook always sends the schema.
- **Its summaries are closer to the text.** In E11 they kept to the facts, used all five points where the text had them and stayed in the asked language. 2B's Japanese gist drifted from the article and its French summary left an English word.
- **But it drops formatting tags far more often.** With the shipped tag rule, Gemma usually translates the sentence well and leaves out every tag, so a page loses its links and bold text there. Putting lost links back afterwards recovers 67 of its 198 lost tags (2B: 19 of 110), but overall more formatting is lost than with 2B. No wording fixed this (see below).
- **It costs speed and size.** About 1.5 times slower to translate a screen, 2.5 times slower to read a long prompt, a 2.8 GB download and about 1.2 GB more GPU memory than 2B.
- **LFM3 1.7B is not suitable.** With thinking off it still wrote reasoning in 20 of 50 replies, every grouping reply without the schema failed, it kept the fewest tags, and one Japanese summary came back in English.

### Tag rule wording for both models (E9, bench 0.1.23)

Run 2026-12-21 on the same machine, Qwen3.5-2B and Gemma 4 E2B, 120 sentences per rule. Three new wordings were added to the three from bench 0.1.10, aimed at Gemma leaving tags out: `required` (a translation missing a tag is wrong), `notMarkup` (the tags are not Markdown or HTML to strip) and `check` (check every tag is in the reply before answering).

| Rule | Qwen3.5-2B | Gemma 4 E2B |
| --- | --- | --- |
| `shipped` | **60** | 21 |
| `example` | 51 | **36** |
| `required` | 57 | 31 |
| `check` | 48 | 26 |
| `previous` | 48 | 27 |
| `notMarkup` | 47 | 17 |

Sentences keeping all their tags, of 120.

- **No wording closes the gap.** Gemma's best rule, `example`, keeps tags in 36 sentences, still well under 2B's 60 with the shipped rule, and the same rule costs 2B nine sentences. Its main fault stays the same: it leaves a tag out (60 times with `example`), often the bold one while keeping the link.
- **Putting lost links back helps Gemma more** (49 of its 168 lost tags with `example`, 2B 19 of 110 with `shipped`), but overall 2B with the shipped rule keeps more formatting: about 139 of 240 tags against Gemma's 121.
- **Gemma still translates better** with tags in place: placed chrF about 51 against 2B's 42 to 43.
- **The shipped rule stays.** It is still the best for 2B, and no single wording is best for both models.

### Tag formats for both models (E9, bench 0.1.24)

Run 2026-12-21 on the same machine, Qwen3.5-2B and Gemma 4 E2B, 120 sentences per variant. The same tags were written three ways on the wire, with the reply read back into Nook's tags so Nook's checks ran unchanged: Nook's `<a1>…</a1>`, real HTML (`<a id=1>…</a>`, `<b id=2>…</b>`, on the idea that models have seen far more real HTML than made-up tags) and numbered brackets (`[1]…[/1]`). `shipped` and `example` repeat the earlier round and gave the same counts, as they should at temperature 0.

| Variant | Qwen3.5-2B kept | Gemma 4 E2B kept | Qwen tags left (of 240) | Gemma tags left (of 240) | Qwen time per text |
| --- | --- | --- | --- | --- | --- |
| `shipped` (`<a1>`) | **60** | 21 | **149** | 109 | 1.29 s |
| `example` (`<a1>` + example) | 51 | 36 | 137 | 121 | 1.20 s |
| `html` | 57 | 20 | 143 | 103 | **0.82 s** |
| `htmlExample` | **60** | 29 | 148 | 114 | 1.03 s |
| `brackets` | 29 | **45** | 89 | **131** | 0.88 s |

"Kept" counts sentences with all their tags in place; "tags left" counts tags in sentences that kept them plus those put back afterwards.

- **Real HTML doesn't help Gemma.** It keeps tags in 20 sentences with `html`, no better than the shipped tags. For 2B it is about as good as the shipped tags.
- **Brackets suit Gemma and not 2B.** Gemma's best result (45 sentences, 131 tags left) comes with brackets, which cost 2B half its sentences (29), mostly from tags left open or misnested; E6 found the same for 2B. No format is best for both, so a single format for every model can't close the gap, and Gemma stays below 2B's formatting with any of them.
- **2B's time per text is mostly batches sent again.** With real HTML tags, 2B had to send fewer batches again text by text (2 of 30 against 5), which is most of its lower time; texts in batches that went through took about as long in every format. Too few batches to call it a gain.
- **The shipped tags stay.**

## Qwen3.5-4B against 2B (bench 0.1.25)

Run 2026-12-21 on the same machine with the `q4f16` builds: E2, E5 (10 sentences per pair), E8 (3 runs per window), E9 and E11. 4B is 2B's larger sibling, so it gets the same prompts, tags and settings with no changes to Nook's model host. GPU memory was not read; the figures are WebLLM's estimates. 2B ran again in the same session and matched its earlier numbers; Gemma 4 E2B's are from the round above (greedy runs repeat exactly).

| | Qwen3.5-2B | Qwen3.5-4B | Gemma 4 E2B |
| --- | --- | --- | --- |
| Download, GPU memory (estimate) | 1.1 GB, 2.2 GB | 2.4 GB, 3.9 GB | 2.8 GB, 3.4 GB |
| Load (warm) | 2.2 s | 3.6 s | 4.5 s |
| Decode, prefill (tokens/s) | 86, 1299 | 60, 729 | 54, 510 |
| First word on a long prompt | 0.6 s | 1.1 s | 1.6 s |
| One screen of page text (E2) | 4.6 s | 6.5 s | 6.9 s |
| Translation chrF, mean of 20 pairs (E5) | 45.2 | 53.0 | **55.6** |
| Grouping pair F1, shipped prompt (E8) | 0.45 | **0.78** | 0.58 |
| Grouping agreement between runs (E8) | 0.26 | **0.72** | 0.54 |
| Sentences keeping their tags, shipped tags (E9) | **60 of 120** | 52 of 120 | 21 of 120 |
| Same, best tag format (E9) | 60 (`shipped`, `htmlExample`) | **75** (`htmlExample`) | 45 (`brackets`) |

- **4B translates much better than 2B**, nearly as well as Gemma: better in all 20 pairs, most where 2B is weakest (English to Swahili 35 against 15, to Tagalog 46 against 37, to Japanese 41 against 31). Into English it is about level with Gemma; out of English Gemma stays ahead.
- **It groups tabs far better than either.** F1 0.78 with precision and recall both about 0.8, the same groups across runs most of the time (0.72), all 15 replies valid and no groups named after a site. The E8 prompt variants all score about the same on 4B, so the shipped prompt stays.
- **Formatting depends on the tag format.** With the shipped tags 4B keeps fewer than 2B (52 against 60; it left every tag out in Chinese), but with real HTML tags and the example (`htmlExample`) it keeps 75, the best of any model, while 2B keeps its 60. Tags left after putting lost ones back: 4B 167 of 240 with `htmlExample`, 2B 149 with the shipped tags.
- **Summaries are fuller**, with all five points where the text has them, but the Japanese summary came back in English twice and was marked unsure (summaries sample, so this may vary run to run). The French one needed a second request.
- **It costs speed and memory**, about the same as Gemma: 1.4 times slower per screen than 2B and about 1.6 GB more GPU memory, but a smaller download than Gemma and no model host changes.

Following this round, Nook offers 4B as an option beside 2B, and sends its tags as real HTML with the worked example (E9's `htmlExample`, now `shipped`; the old tags are `numbered`), since that format keeps 4B's tags best and costs 2B nothing.

## Hy-MT3 1.8B, a translation model (cloud trial)

Run 2026-12-23 on a cloud machine's CPU, not in the bench: Tencent's Hy-MT3 1.8B, a model that only translates, on E5's and E9's sentences with the bench's own scoring. 2B's and 4B's numbers are the owner's GPU runs above. "Converted" is the WebLLM build [models/hy-mt3/](../models/hy-mt3/README.md) makes, its 4-bit weights unpacked for the CPU. The build itself also loaded in WebLLM on a software GPU and translated five texts correctly, too slowly to score. The owner's GPU run is below.

| | Hy-MT3, Tencent's file (1.35 GB) | Hy-MT3, converted (0.97 GB) | 2B | 4B |
| --- | --- | --- | --- | --- |
| Mean chrF, 20 pairs (E5) | **57.5** | 56.4 | 45.2 | 53.0 |
| French sentences keeping their tags, of 24 (E9) | **23** | 21 | 17 | 21 |
| Japanese, of 24 | **20** | 16 | 5 | 7 |

- **Prompt.** It did best with Tencent's own prompt, one text per request, and Nook's tag rule in front of a text with tags. Nook's own prompt and batches also work, a little worse (23 French and 18 Japanese sentences kept their tags).
- **The two additions to the prompt stay** (checked 2026-12-28 on the CPU with the converted weights, 96 sentences with a bold span and a link: French, German and Spanish into English, and English into French). With the source language named and the tag rule in front, 83 kept their tags; with the language alone 73, and with Tencent's exact prompt 69. chrF was 62.5, 63.4 and 63.2, a gap small enough to be luck. On a French Wikipedia page, wrong rare words ("faides" as "subsidies") came back whatever the prompt, and Tencent's suggested sampling mostly gave the same mistakes.
- **Fewer tags, and neighbouring links sent as one** (checked 2026-12-29 the same way, on 240 French texts with formatting from the front page and seven articles of French Wikipedia, into English). Before the change, 236 kept every tag, so the model rarely loses one. The visible faults had two other causes:
  - *Links next to each other.* The words stay in the tags' order: "physicist German", "Galile observ Neptune", "a cheese Normandy". No wording of the tag rule changed that, not even with an example of words changing places or with no rule at all; the same texts without tags came out right. Sent as one link they do too. It is rare in French: 14 of about 3,370 texts on those pages. In 9 of the 14 every link got its own words back, and in 5 one link holds the whole phrase and the other is empty.
  - *Tags that mark nothing visible.* Leaving them out took 23% of the tags off these pages (14,417 to 11,107). In the 46 of the 240 texts this changed, the translations were as good or a little better: "wins the 'presidential election" lost its stray apostrophe, and "under license Creative Commons" became "under Creative Commons BY-SA license".
- **Some quality goes in the conversion.** Tencent's compressed file mixes sizes: attention in 8 bits, the word table and a third of the feed-forward weights in 6, the rest in 4. WebLLM's standard format keeps all of these in 4 bits, as for Qwen.
- **Weak at short labels.** On menu and button texts it is no better than 2B, and 4B is best.
- **It can't replace Qwen**, which Nook still needs for summaries and for naming tab groups, so it would be a second download of about 1 GB.

### On a real GPU (bench 0.1.30)

Run 2026-12-28 on the owner's machine: E2, E5 and E9 with the converted build and 2B. 4B's figures are from bench 0.1.25 above, on the same machine; 2B's E5 scores came out exactly as they did then, so the two rounds compare. GPU memory was not read; the figures are estimates.

| | Hy-MT3 1.8B | Qwen3.5-2B | Qwen3.5-4B |
| --- | --- | --- | --- |
| Download, GPU memory (estimate) | 1.0 GB, 2.1 GB | 1.1 GB, 2.2 GB | 2.4 GB, 3.9 GB |
| Load (warm) | 1.8 s | 2.2 s | 3.6 s |
| Decode, prefill (tokens/s) | 101, 2241 | 89, 1290 | 60, 729 |
| One screen of page text (E2) | 5.0 s | **4.4 s** | 6.5 s |
| Translation chrF, mean of 20 pairs (E5) | **56.4** | 45.2 | 53.0 |
| Sentences keeping their tags (E9) | **99 of 120** | 60 of 120 | 75 of 120 |
| Same, French / German / Spanish / Japanese / Chinese, of 24 each | 21 / 21 / 22 / 15 / 20 | 17 / 14 / 16 / 5 / 8 | 21 / 21 / 20 / 7 / 6 |
| Time per formatted text (E9) | 0.8 s | 0.9 s | 1.1 s |

- **The converted build does as well in WebLLM as on the CPU:** the same mean chrF, and 21 and 15 French and Japanese sentences with their tags against 21 and 16.
- **It translates better than 2B in all 20 pairs, and than 4B in 14.** The gain is largest where Qwen is weakest: English to Swahili 57 against 15 (2B) and 35 (4B), to Tagalog 66 against 37 and 46, to Japanese 43 against 31 and 41. 4B stays ahead for French both ways and for German, Spanish, Polish and Ukrainian into English.
- **It keeps formatting far better**, above all in Japanese and Chinese.
- **A screen takes a little longer than with 2B**, although it writes faster, because its replies are longer (476 tokens against 362 on the first screen). It is still quicker than 4B.
- **Not tested here:** whole pages in the browser, short labels, and switching between it and Qwen.

### Naming the source language, and short labels (cloud CPU)

Run 2026-12-28 with the converted build unpacked for the CPU, as in the trial, to see what helps menu and button texts. By hand, not a score.

- **Naming the source language helps single words.** With "Translate the following French text into English" rather than "the following text", "Petite", "Sombre" and "Début" came out as "Small", "Dark" and "Start" where they had come back wrong or unchanged. "Clair" and "Enregistrer" stayed wrong.
- **It changes sentences little**: chrF with the source named against not, on E5's first 10 sentences: French to English 62.9 against 63.5, German to English 58.9 against 60.4, Japanese to English 58.8 against 59.4, English to German 64.1 against 63.4, and to Japanese 40.6 against 42.8.
- **It keeps formatting as well**: on E9's 24 French sentences 21 kept their tags with the source named and 21 without; on the 24 Japanese ones 18 did, against 16 without in the trial above.
- **Sending the text around a label makes it worse.** With Tencent's own format for background information, words of the background came back in the label's translation.

**Outcome.** Owner decision (2026-12-28): Hy-MT3 translates in Nook, and Qwen writes the summaries and names the tab groups. The download grows by about 1 GB, and only one of the two is on the GPU at a time. The 4B option is then for better summaries and names.

## Tab grouping by similarity (E12, bench 0.1.27)

Run 2026-12-22 on the same machine in Chrome 159, with `q4f16` builds. Harrier 0.6B, an embedding model converted by [models/harrier](../models/harrier/README.md), found the groups and the chat models named them. The grouping cutoff was picked on E8's five windows; the six new ones were written to check it. How E12 works is in [bench/README.md](../bench/README.md#tab-grouping-by-similarity-e12).

| | Harrier 0.6B | Shipped prompt, 2B | Shipped prompt, 4B |
| --- | --- | --- | --- |
| Pair F1, E8's windows | **0.83** | 0.45 (earlier run) | 0.78 (earlier run) |
| Pair F1, new windows | **0.77** | 0.55 | 0.66 |
| Agreement between tab orders, new windows | the same by design | 0.45 | 0.64 |
| Time per window | 0.1 s, plus 0.3 to 2.9 s for names | 2.7 s | 2.3 s |
| Load (warm) | 1.3 s | 1.8 s | 3.0 s |
| GPU memory, all programs (1.1 to 1.5 GB before any model) | 1.5 GB, 1.7 GB after grouping | 2.3 GB | 3.7 GB |

- **Harrier groups better than either chat model** on the made-up windows, new ones included, and needs far less memory than 4B.
- **Its mistakes are merges and loose ends.** It put the French window's trip and car tabs in one group (precision 0.37), and mixed groceries with gifts in the shopping window (F1 0.57), where every model struggles.
- **The cutoff matters.** Average linkage does best at 0.22 to 0.24 on both sets and drops quickly outside 0.20 to 0.26.
- **2B misnames groups.** Asked for all the names in one reply, it called a cooking group "Canadian Tax Services" and gave a group of TV shows another group's page title. 4B's names mostly fit. Asking for one name per request fixed this in the next round.
- **On one real window** of 13 tabs, scored by hand, 4B's prompt did best (0.95), then Harrier (0.86, one unrelated tab joined to a group of eight), then 2B's prompt (0.24).

### Two sizes of Harrier, and one name per request (bench 0.1.28)

Run 2026-12-22 on the same machine. Each size has its own cutoff, picked on E8's five windows. 1.2 GB of GPU memory was in use before any model loaded, and it is taken off here.

| | Harrier 0.6B | Harrier 270M |
| --- | --- | --- |
| Pair F1, E8's windows | **0.83** | 0.80 |
| Pair F1, new windows | **0.77** | 0.70 |
| Pair F1, one real window of 13 tabs, scored by hand | **0.86** | 0.64 |
| Time per window | 0.10 s | 0.05 s |
| Naming all groups of a window, 2B / 4B | 0.7 / 1.1 s | 0.6 / 1.1 s |
| Load (warm) | 1.3 s | 1.4 s |
| GPU memory | about 0.6 GB | about 0.4 GB |
| Download | 336 MB | 151 MB |

- **270M comes close, but leaves more tabs out of their group.** Where it scores lower it mostly splits a topic up: three of the five Python tabs were left loose or grouped with something else. On the real window it also made a group of four mostly unrelated tabs.
- **It is not worse everywhere.** 0.6B scored higher on six windows and 270M on four, with one tie. 270M kept the French window's trip and car tabs apart, which 0.6B did not.
- **The saving is small in use:** about 0.2 GB of GPU memory and 0.06 s per window. By comparison, 2B took about 1.2 GB and 4B about 2.7 GB.
- **One name per request works.** Neither chat model gave a group another group's name. Groups that mix topics still get odd names, such as "Travel Diary" for a mail and a calendar tab, and some of 2B's are vague ("Online Shopping").
- **Owner decision (2026-12-22): Nook ships 270M** (0.10.0). It is nearly as good, and the smaller download and lighter load suit something that runs beside the chat model. How Nook uses it is in [architecture.md](architecture.md#tab-tools).

## Summaries with and without sampling (cloud CPU)

Run 2026-12-24, outside the bench, with 4-bit GGUF files on a CPU rather than the WebLLM builds. Each model summarized the same 24 news articles with Nook's own prompt, with the request repeated after the text: 4 in English, 12 in French, Japanese or Spanish asked for in their own language, and 8 English ones asked for in French or Japanese. Each summary was read against its article and marked from 0 (unusable) to 3 (accurate and clear), in shuffled order without the settings shown. "Sampled" is what Nook used until then, the settings Qwen recommends for direct answers: temperature 0.7, top_p 0.8 and a presence penalty of 1.5.

| | Sampled | Greedy (temperature 0) |
| --- | --- | --- |
| Qwen3.5-2B, average mark | 1.0 (two runs) | **1.6** |
| Qwen3.5-2B, marked 1 or less | 15 and 16 of 24 | **7 of 24** |
| Qwen3.5-4B, average mark | 2.3 | **2.6** |
| Qwen3.5-0.8B, average mark (12 articles) | 0.5 | **1.2** |

- **Sampling made the models invent things.** 2B named the wrong prime minister, gave a football match a made-up stadium and crowd, and added a year to a date that had none. Nook therefore asks for summaries greedily, as it does for translations.
- **Greedy replies loop now and then**, 1 of 24 on 2B and 3 of 24 on 0.8B, all in Japanese. Nook's repetition guard cuts a reply where it starts to loop, and Nook then asks once more at temperature 0.5. In 10 such second tries on the looped articles, 8 came back without a loop or a repeated line (2B 4 of 4, 0.8B 4 of 6).
- **Asking 2B to check and correct its own summary barely helped** (1.2 against 1.1 for the summaries it started from). It fixed a few names and numbers, missed most mistakes, lost the bullet points in 8 of 24, and doubled the time.
- **Its yes or no on each line is a better sign.** Averaged over a summary, its confidence that each line is right followed the marks (correlation 0.69 over 72 summaries), and the 9 summaries below 0.45 averaged 0.3. Not built; see [backlog.md](backlog.md).
- **The marks are one reader's**, on news articles only. Long pages read in parts were not tried.

## Lines within a text (cloud CPU)

Run 2026-12-29, outside the bench, with Tencent's own 4-bit file (Q4_K_M) of Hy-MT3 at temperature 0. It asked how to translate text with line breaks in it, which Nook used to send, and put back, as one line. Twelve short texts (Japanese, French, German, Spanish and English) were sent three ways: each line alone, all lines together with their breaks, and all on one line.

- **Each line alone breaks sentences that run over a line.** An e-mail wrapped at a fixed width came back with "Next Tuesday is postponed to the following week, in" and "reason for the absence of several members of the group who".
- **Together, the reply's line count tells the two apart.** All five lists, addresses and poems came back line for line. Of the seven with a sentence broken over lines, six came back on one line, and the one with two sentences on two, all of them well translated.
- **Lines read together also translate better:** "対応予定" became "planned support", against "Scheduled" for the line alone.
- **On a shop page** whose description is lists in plain newlines, run through Nook's own code, every line came back in its place: 12 requests, none sent twice.

Small numbers, read by eye. How Nook uses it is in [translate-page.md](translate-page.md#lines-go-together).

## References (cloud CPU)

Run 2027-01-02, outside the bench, with the same file of Hy-MT3, French into English, through Nook's own code and Chromium's language detection. It asked why Translate page counts parts of a long Wikipedia article as not translated.

- **The reference lists of "Sargon d'Akkad" gave 10 failures in 170 texts,** all book and article references. The model had translated nearly all of them well, and Nook's check took them for text handed back: the title and names stay, only "dans" becomes "in", and detection calls the whole still French or German. The second try never helped.
- **On four articles the check turned down 50 of 302 replies,** 48 of them to references. These were texts whose language detection is sure of, the only ones it can turn down. None was a sentence handed back. Some references did come back unchanged, a few with a "dans" left in them.
- **A year, names and numbers tell references apart.** Names and numbers make up 43% or more of each of the 50, and all but one have a year. So do none of 24 French sentences, 3 of 24 German ones, whose nouns have capitals too, and 62 of 1,623 other texts on the four articles, mostly captions and lists. With any number in place of a year it was 110 of those, and opening hours and recipes passed as well.
- **With references let through,** one of the 302 is still turned down, the one with no year, and the 10 failures are gone, with 10 fewer requests.

How Nook uses it is in [translate-page.md](translate-page.md#checking-a-reply).

## Dates (cloud CPU)

Run 2027-01-02, outside the bench, with the same file of Hy-MT3, French into English, through Nook's own code. It asked where "22ndth century" and "21stcentury" on "Sargon d'Akkad" come from: the model, or Nook putting the pieces back.

- **The model wrote them, because the tags split the number.** French Wikipedia sets "XXIIe" as small capitals and a raised "e", so it went out as two tagged pieces, and the model translated each: "22nd" and "th", or "21st" and "century".
- **Sent as one word, the garbled dates are gone.** Of 140 texts with such numbers from five articles, 9 came back garbled before and none after. Century numbers left in Roman numerals with an English ending ("XVIIIth century") fell from 32 texts to 11, and ones with the French ending still on ("IIe millennium") from 12 to 7.
- **Ordinary sentences gain too.** 18 made-up ones, as shops, news and property sites write them ("the 2nd floor", "July 31st", "21st century home", "2de verdieping"), from English, Dutch and French into five languages. Sent in pieces, five came back plainly wrong ("le 31 juilletème", "the 2floor", "On the 3day", "The 2th article", "Cette 21e siècle maison") and others odd ("12ième"). Sent whole, none did.
- **Little else changed.** No text failed or got more than 15% shorter, 4 were sent twice against 7, and 354 of 386 links were kept against 348. One date got worse: "(c. 1920-1881 av. J.-C.)", whose "c." has a tag of its own, became "(BC 1920–1881 BCE)".
- **Helium on a real GPU agrees.** The whole "Sargon d'Akkad" page, translated into English the same day, has none of the garbled dates: no "BC BC", which had been seen there once and never came up on the CPU, no "22ndth" and no "21stcentury". Every year and century on the page matches the original. Of 26 century and millennium numbers, 16 came back fully in English, 4 as "XVIIth century" and 6 as "XVIIIe century".

How Nook uses it is in [translate-page.md](translate-page.md#fewer-tags-go-astray).
