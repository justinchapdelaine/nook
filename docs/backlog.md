# Backlog

Ideas and known gaps that are not built yet, gathered from the phases in [plan.md](plan.md), the bench results and review. None is promised; each is here so it isn't lost.

## Before the first store submission

See [Before submitting](../CHROMEWEBSTORE.md#before-submitting) in the store listing. The screenshots should show the current look.

## Features

- **Per-site auto-translate**, with an optional host permission asked for each site.
- **Near-duplicate tabs**, beyond the exact matches Close duplicates finds today.
- **Summaries, beyond the first version:** a copy button, showing a page's summary again without asking the model, summarizing a tab from the tab menu, and asking questions about the page. A page's reference lists are left out only where they are marked up (Wikipedia's, and the bibliography and endnote roles); dropping sections headed "References", "External links" and the like would reach more sites, at the risk of cutting real content such as a recipe's notes. A summary bench round would give repeatable checks: fixed saved texts (a long Wikipedia article, a news story, a blog post, a French page, selections), the format and language checked in code, and time per page and note rounds. Summary quality is measured only by hand, on 24 news articles ([bench-results.md](bench-results.md#summaries-with-and-without-sampling-cloud-cpu)); long pages read in parts are not, nor is the part size.
- **Catching a bad summary.** Nothing checks that a summary is true to the text, and 2B still gets some badly wrong. Asking the model yes or no whether each line is right, and averaging how sure it is, picked out the worst ones well in a trial (same section). Nook could then ask again or say the summary may be wrong. It needs the token probabilities from WebLLM and costs one short request a line.
- **Frames and shadow roots.** Translate page covers only the top frame and doesn't reach a page's own shadow roots. The Translate selection shortcut also reads only the top frame, so a selection inside an embedded frame gets "Select some text to translate first." (the right-click menu works there).

## Translation quality

- **French handed back untranslated.** On French Wikipedia's front page, 2B handed back about a dozen batches in French, with the old tags as with the HTML ones; Nook turns them down and sends each text alone, but a few come back in French again and keep their original (7 parts on 2026-12-21). 4B did it far less. A last try with other wording or a little sampling could rescue them; measure it in the bench first.
- **Short labels.** Labels such as "Couleur (bêta)" are translated alone and come out wrong or untranslated (seen on French Wikipedia). They could be sent with the text around them; measure it in the bench first.
- **Lost words and links.** A tag's words can still be lost when they are a date, repeat elsewhere in the text, or come back rephrased, since tags are put back only where their words occur once, unchanged.
- **A closing tag left out.** The commonest tag loss into European languages (E9). It could be put back when the words it should end at can be found.
- **Tagged texts are slower**: 1.1 to 3 times as long as the same text plain on 2B, more than the tags explain (E9).
- **Weaker languages.** Japanese, Chinese and Tagalog are noticeably weaker with 2B, and still behind the others with the optional 4B (bench-results.md, "Qwen3.5-4B against 2B"). In the bench 4B also wrote one Japanese summary in English, twice; a first try in Nook came back in Japanese.
- **Gemma 4 E2B as an optional model.** Benched against 2B (bench-results.md, "Newer models against 2B"): clearly better translation, grouping and summaries, but slower, a 2.8 GB download, and it leaves formatting tags out far more often, which no tag rule wording fixed. Offering it needs Nook's model host to pass WebLLM's model manifest and buffer size and to skip the empty think block, as the bench host does (`bench/models.json`). Real HTML tags and numbered brackets didn't fix it either (E9, bench 0.1.24): brackets suit Gemma best (45 of 120 sentences against 2B's 60 with the shipped tags) but halve 2B's, so only a tag format chosen per model would get Gemma that far. LiquidAI's LFM3-Omni, a chat model without reasoning, is worth benching once WebLLM has a build.

## Translation speed

- **Track what is on screen with an `IntersectionObserver`** rather than measuring every waiting block after each scroll. It would also let blocks far off screen wait until they come near. Measure on a long page (a big Wikipedia article) first: the measuring may already cost little next to a request.

## Model host

- **Offer the GPU program fix to WebLLM.** Nook patches WebLLM at build time so every GPU program compiles while the model loads, which stops the first reply after a browser restart from freezing the browser (`build/webllm-preload-all.ts`, E10 in bench-results.md). Reporting it upstream, with the patch, would let Nook drop it; others hit the same freeze ([web-llm #694](https://github.com/mlc-ai/web-llm/issues/694)). Owner decision (2026-12-17): not for now.

## Tab grouping

- **More clues for which tabs go together.** The tab that opened another, and tabs side by side, may say what titles don't; neither can be measured on made-up windows. A page's own description might help too, but reading it needs access to every site. Naming what a site is for, the words two titles share and the same site were tried and added little (Harrier 270M, pair F1 0.71 to 0.78 against 0.76).

## Bench

- Move the bench's E1 to E7 onto Nook's own model host (`extension/core/runtime`) and prompts when a round next needs them, and delete the bench's copies.

## Dependencies

- **Drop the `domutils` override** in `package.json` once WXT's HTML parser (`linkedom`) uses `htmlparser2` 11 or later. Until then the parser asks for `domutils` 3, which has known security flaws and no fixed 3.x release. Only the build uses it; none of it ships in the extension.
