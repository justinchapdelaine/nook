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

- **Short labels.** Labels such as "Couleur (bêta)" are translated alone and come out wrong or untranslated more often than sentences. Naming the page's language in the request helped (bench-results.md, "Hy-MT3 1.8B, a translation model"), and sending the text around a label with it made them worse. A bench round on real menus and buttons would give a score to work from.
- **Lost words and links.** A tag's words can still be lost when they are a date, repeat elsewhere in the text, or come back rephrased, since tags are put back only where their words occur once, unchanged.
- **Lines that break after an initial.** In a long text wrapped with line breaks, `endsBetween` in `lines.ts` still takes a line ending in "Selon A." for the end of a sentence, so the name can be cut off there. It needs a block over 400 characters with a break right after the initial. `endsInDoubt` in `segments.ts` could be used there too.
- **Footnote numbers that lose their link.** When a reply comes back without tags, a note's number ends up right against the word before it ("Nippur18"). Nook looks only for whole words, so it takes the number for part of that word: the number stays plain text, and the note's empty brackets land elsewhere ("Umma[]"). Three of the notes on a long French Wikipedia article came out this way.
- **Dates with a part twice or a space missing.** On the same article "XXIe siècle av. J.-C." became "XXI century BC BC", and others "7thth century" and "8thcentury". Wikipedia marks up the pieces of a date separately; whether the model repeats the words or Nook puts the pieces back wrongly isn't known yet.
- **Words lost when a page tidies its text.** Nook empties some of a block's text nodes while its translation is in. A page that then calls `normalize()`, as search highlighters do, removes the empty ones, and Show original can't put their words back. Emptied spaces are handled (`putBack` in `blocks.ts`); emptied words aren't.
- **Links that change places.** When two neighbouring links swap in the translation ("physicien allemand", "German physicist"), the second holds both words and the first is left empty. Keeping both would mean moving the page's elements, and moving them back for Show original. The same happens when the words translated on their own don't match those in the phrase, even between languages with the same word order (French into Spanish), where sending the links apart would have kept both. It is rare on French Wikipedia (14 of about 3,370 texts have such links).
- **Links in a sentence laid out over several lines.** When the reply loses its tags, the sentence is laid out by length alone, and a link's words are then looked for only on the link's own line. Words that landed on another line stay plain text, and the link is left empty. Finding them in the whole sentence before it is laid out would keep the link. For two neighbouring links alone on a line, Nook can't tell a menu from the middle of a sentence, so they never change places.
- **Sentences that run over a line break in a selection.** Translate selection sends each line alone, so a sentence wrapped at a fixed width reads badly there. Translate page sends the lines together and matches the reply to them (`settleLines`), but needs the whole reply first, while a selection streams.
- **Numbers and addresses on a line of their own.** Translate page leaves such a line as it is and sends the lines on either side apart, so a sentence with "10:30" alone on its middle line is read in two halves. Sending the line along would keep it whole, but gives the model a chance to change the number.
- **A closing tag left out.** The commonest tag loss into European languages (E9). It could be put back when the words it should end at can be found.
- **Tagged texts are slower** than the same text plain, more than the tags explain (E9).
- **Languages not measured.** Nook offers Italian, Portuguese, Dutch, Russian, Turkish and Korean without having measured them. FLORES has them all, so E5 could.
- **Gemma 4 E2B as an optional model for summaries and names.** Benched against 2B (bench-results.md, "Newer models against 2B"): clearly better grouping and summaries, but slower and a 2.8 GB download, and in a cloud trial about level with the 4B already offered. Offering it needs Nook's model host to pass WebLLM's model manifest and buffer size and to skip the empty think block for it, as the bench host does (`bench/models.json`).

## Translation speed

- **Lists of references.** Each note is a request of its own, with the whole tag rule in its prompt for a few words. On a long French Wikipedia article the notes took about four times as many requests as the same amount of text in the article, and twice the characters with their tags. Many are names and page numbers that stay as they are, and one that comes back unchanged can be asked for again. In Helium, 11 book and journal references on that article were each asked for twice and still counted in "11 parts couldn't be translated", though they are mostly names and titles; they shouldn't count as failures. Sending several together, or leaving out those with nothing to translate, would save most of it. Time it on a real GPU first.
- **Track what is on screen with an `IntersectionObserver`** rather than measuring every waiting block after each scroll. It would also let blocks far off screen wait until they come near. Measure on a long page (a big Wikipedia article) first: the measuring may already cost little next to a request.

## Model host

- **Keep both language models loaded on large graphics cards.** The translation model and the chosen one take turns, so a summary followed by a translation waits about 2 s for the switch. A card with room for both (about 4.5 GB) could keep them; WebGPU doesn't say how much memory there is, so it would have to be a setting or a guess.
- **Load the model again after a lost GPU, and retry once.** A reply that fails because the GPU was lost (after sleep, a driver reset, or another program filling its memory) shows WebGPU's own error, and the user has to ask again. Group tabs already tries once more by itself; `generate` in `extension/core/runtime/host.ts` doesn't.
- **Offer the GPU program fix to WebLLM.** Nook patches WebLLM at build time so every GPU program compiles while the model loads, which stops the first reply after a browser restart from freezing the browser (`build/webllm-patches.ts`, E10 in bench-results.md). Reporting it upstream, with the patch, would let Nook drop it; others hit the same freeze ([web-llm #694](https://github.com/mlc-ai/web-llm/issues/694)). Owner decision (2026-12-17): not for now.

## Tab grouping

- **More clues for which tabs go together.** The tab that opened another, and tabs side by side, may say what titles don't; neither can be measured on made-up windows. A page's own description might help too, but reading it needs access to every site. Naming what a site is for, the words two titles share and the same site were tried and added little (Harrier 270M, pair F1 0.71 to 0.78 against 0.76).

## Bench

- Move the bench's E1 to E7 onto Nook's own model host (`extension/core/runtime`) and prompts when a round next needs them, and delete the bench's copies.

## Dependencies

- **Drop the `domutils` override** in `package.json` once WXT's HTML parser (`linkedom`) uses `htmlparser2` 11 or later. Until then the parser asks for `domutils` 3, which has known security flaws and no fixed 3.x release. Only the build uses it; none of it ships in the extension.
