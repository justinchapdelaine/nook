# Backlog

Ideas and known gaps that are not built yet, gathered from the phases in [plan.md](plan.md), the bench results and review. None is promised; each is here so it isn't lost. Remove an item when it is built or dropped, and record the design in [architecture.md](architecture.md) when it lands.

## Before the first store submission

The open items in [CHROMEWEBSTORE.md](../CHROMEWEBSTORE.md#before-submitting): screenshots with the current look, taken on a machine with a graphics card; a monitored contact email on the developer account; the privacy policy URL checked live; and a last manual pass in Helium and Chrome on the release zip.

## Features

- **Per-site auto-translate**, with an optional host permission asked for each site.
- **Near-duplicate tabs**, beyond the exact matches Close duplicates finds today.
- **Frames and shadow roots.** Translate page covers only the top frame and doesn't reach a page's own shadow roots.

## Translation quality

- **Short labels.** Labels such as "Couleur (bêta)" are translated alone and come out wrong or untranslated (seen on French Wikipedia). They could be sent with the text around them; measure it in the bench first.
- **Lost words and links.** A tag's words can still be lost when they are a date, repeat elsewhere in the text, or come back rephrased, since tags are put back only where their words occur once, unchanged.
- **A closing tag left out.** The commonest tag loss into European languages (E9). It could be put back when the words it should end at can be found.
- **Tagged texts are slower**: 1.1 to 3 times as long as the same text plain on 2B, more than the tags explain (E9).
- **Weaker languages.** Japanese, Chinese and Tagalog are noticeably weaker with 2B. A better model is a config change, tested in the bench first; Qwen3.5-4B needs about 3.9 GB of GPU memory.

## Tab grouping

- 2B splits related topics and depends on tab order (E8). Not yet tried: naming the topics first and then assigning each tab one of them (two requests, or one schema), and a worked example in the prompt. E8 can measure either.

## Bench

- The bench still has its own model host and prompts for E1 to E7. E8 and E9 import Nook's shipped code; a later round that needs the real host should move the bench onto `extension/core/runtime` and delete its copy.
