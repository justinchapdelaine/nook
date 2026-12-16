# Backlog

Ideas and known gaps that are not built yet, gathered from the phases in [plan.md](plan.md), the bench results and review. None is promised; each is here so it isn't lost.

## Before the first store submission

See [Before submitting](../CHROMEWEBSTORE.md#before-submitting) in the store listing. The screenshots should show the current look.

## Features

- **Per-site auto-translate**, with an optional host permission asked for each site.
- **Near-duplicate tabs**, beyond the exact matches Close duplicates finds today.
- **Frames and shadow roots.** Translate page covers only the top frame and doesn't reach a page's own shadow roots. The Translate selection shortcut also reads only the top frame, so a selection inside an embedded frame gets "Select some text to translate first." (the right-click menu works there).

## Translation quality

- **Short labels.** Labels such as "Couleur (bêta)" are translated alone and come out wrong or untranslated (seen on French Wikipedia). They could be sent with the text around them; measure it in the bench first.
- **Lost words and links.** A tag's words can still be lost when they are a date, repeat elsewhere in the text, or come back rephrased, since tags are put back only where their words occur once, unchanged.
- **A closing tag left out.** The commonest tag loss into European languages (E9). It could be put back when the words it should end at can be found.
- **Tagged texts are slower**: 1.1 to 3 times as long as the same text plain on 2B, more than the tags explain (E9).
- **Weaker languages.** Japanese, Chinese and Tagalog are noticeably weaker with 2B. A better model is a config change, tested in the bench first; Qwen3.5-4B needs about 3.9 GB of GPU memory.

## Translation speed

- **Track what is on screen with an `IntersectionObserver`** rather than measuring every waiting block after each scroll. It would also let blocks far off screen wait until they come near. Measure on a long page (a big Wikipedia article) first: the measuring may already cost little next to a request.

## Model host

- **The browser freezes while the model loads.** The first translation after the model host opens freezes scrolling and other UI for a few seconds while about 1.1 GB of weights go into GPU memory and WebLLM compiles its GPU programs; later translations don't (seen in Helium on Windows). WebLLM's own demo, chat.webllm.ai, does the same, so it isn't Nook's setup: the model already runs in a worker, but the browser draws every tab with the same GPU. Others report it upstream too ([web-llm #694](https://github.com/mlc-ai/web-llm/issues/694), open with no maintainer answer; [#235](https://github.com/mlc-ai/web-llm/issues/235)). WebLLM 0.2.89 is the newest release and still does it. It already sends the weights to the GPU one piece at a time. Ideas: run a one-word reply while loading, so the first reply's cost lands in the load; start loading a moment earlier, such as when the toolbar menu or selection bubble opens. E10 (2026-12-16, in bench-results.md) found the freeze is the first reply after a browser restart: WebLLM compiles 80 of its 89 GPU programs there with the synchronous WebGPU call, which holds up the browser's GPU process (8.4 s stalled on 2B). Pacing the 9 compiled at load is pointless. Cause: WebLLM compiles ahead only the first of the library's GPU program modules. A build-time patch that compiles every module's programs during the load removed the freeze in E10 (bench 0.1.18); next is to bring it into Nook.

## Tab grouping

- 2B splits related topics and depends on tab order (E8). Not yet tried: naming the topics first and then assigning each tab one of them (two requests, or one schema), and a worked example in the prompt. E8 can measure either.

## Bench

- Move the bench's E1 to E7 onto Nook's own model host (`extension/core/runtime`) and prompts when a round next needs them, and delete the bench's copies.
