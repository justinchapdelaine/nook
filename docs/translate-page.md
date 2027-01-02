# Translate page

How Nook translates a whole page in place and puts it back. This is the current design, kept up to date like [architecture.md](architecture.md), which covers the rest of Nook. The measurements behind it are in [bench-results.md](bench-results.md), and known gaps are in [backlog.md](backlog.md), mostly under [Translation quality](backlog.md#translation-quality).

| Step | Code |
| --- | --- |
| Run a translation: the queue, requests, the page's changes, Show original | `extension/features/translate/page.ts` |
| Read the page's text as blocks and lines | `extension/features/translate/blocks.ts`, with `elements.ts` |
| Choose what gets a tag | `extension/features/translate/formatting.ts` |
| Detect the language | `extension/features/translate/detect-language.ts`, with `extension/core/tasks/language.ts` |
| Cut blocks into the texts to send, and join them again | `extension/features/translate/segments.ts` |
| Ask the model, and settle a reply of several lines | `extension/core/tasks/translate.ts`, with `lines.ts` |
| Check a reply, and ask once more | `extension/core/tasks/checked.ts`, `scripts.ts` and `language.ts` |
| Write, read and check the tags | `extension/core/tasks/tags.ts` |
| Put back tags a reply lost | `extension/core/tasks/keep-tags.ts` |
| Send neighbouring links as one | `extension/core/tasks/link-phrases.ts` |
| Put a translation in the page and take it out | `extension/features/translate/write-blocks.ts` |
| Show progress | `extension/features/translate/indicator.ts` |

The prompt, the token limit and the repetition guard are shared with Translate selection, and are described under [Translate selection](architecture.md#translate-selection).

Two rules hold throughout:

- The page's elements are never moved or rebuilt. Only the text in them changes.
- Model output only ever goes into text nodes. Its tags are read with a pattern, never parsed as HTML.

## Starting it

*Translate page* is on the page's context menu and the toolbar menu, with a shortcut the user can set (Chrome takes at most four suggested keys, and the tab tools and Translate selection have them).

- Only the top frame is translated. Frames inside the page stay as they are.
- Picked again while the page is translated, or being translated, it shows the original. The labels stay fixed, since the menu can't know a page's state without access to it.

## Reading the page

### Blocks

A block is any element that lays out as a block (a paragraph, heading, list item, cell, or a `div` with text of its own), together with the text directly in it. That includes text in inline elements such as bold or links, but not text in a block inside it.

- **Items on one line.** A list item, or an element whose CSS draws separators around it (a `::before` or `::after` string with punctuation, as horizontal lists of links use for " · "), is a block even when laid out inline. Taken with its parent, the items would run together in what is sent, and the emptied items would leave their separators behind.
- **A block inside a block.** Text on either side of it (text, a paragraph, more text) makes two blocks, so each translation stays in its place. So does text on either side of an inline-block or other inline block within a line.
- **Spaces.** In the text sent, whitespace between nodes counts as a space.

### Lines

A line break the page shows ends a line of the block: a `<br>`, or a newline where the CSS keeps them (`white-space-collapse`, which `pre-line` and `pre-wrap` set). Each line is translated in its own place, and the breaks, blank lines and indents between them stay the page's. A `<br>` the page hides is a space. A line with no words, or only a web address, isn't sent.

### What is left out

- Text with no letters.
- Text with no size (`font-size: 0`, such as brackets that only show when copied).
- Text in code, `pre`, form fields, editable areas, `translate="no"`, `.notranslate`, scripts, SVG and similar.
- Text inside a page's own shadow roots, which isn't reached.

### Without freezing the page

At the start the page is walked once: its nodes are listed in one go, then their styles are read and the blocks' lines put together in steps of about 50 ms that give way to the page (`scheduler.yield`). Text the page adds or replaces later is collected the same way, in the background. The `MutationObserver` starts before that walk; what the page changes during it is held until the blocks are known, then handled as in [Pages that change](#pages-that-change).

## Language

- **The page's language** is detected on a sample of its blocks (2,000 characters), with the `lang` attribute as the fallback. An attribute naming the target isn't taken as the source.
- **A page already in the target language** says so in the indicator and stops, when its sample is reliably in that language. The `lang` attribute alone never stops it, since many sites set it whatever they say.
- **Each block's language** is detected again when its turn comes: a block reliably in the target language is skipped, and one reliably in another language is translated from that. Short text often isn't reliable, so it counts as the page's language rather than being skipped.
- Each distinct text is detected once, so repeated text such as menu items costs one detection.

## Order

The translator keeps its own queue rather than handing everything to the model host (the offscreen document that runs the models, see [Hosting](architecture.md#hosting)), so the order follows the user's scrolling.

- Each request takes a text of the waiting block nearest the viewport, hidden ones last. The order is measured again only after scrolling, resizing or new blocks.
- A request for a block on screen is sent as `user` work, which goes ahead of background work and stops it. Any other is sent as `background` work.
- Two requests are with the host at once, so the GPU doesn't sit idle between them.

Translations are kept in memory for the page (the 5,000 most recent), so repeated text, such as menu items, and translating again cost nothing.

## One text a request

Each request takes one text, which is what the translation model is made for, so texts can't be dropped, merged or slid into each other's place. Most blocks are one text. A long one is cut into pieces, each a request of its own, and text from two blocks never shares a request.

### Lines go together

A sentence may run over a line break, and comes out wrong when each line is sent alone. So the lines of a block go together, up to a blank line or 400 characters. Past 400, the request ends after the last line that ends a sentence. Running text with no such line goes on, up to 1,200 characters, rather than be cut inside a sentence. Any other lines, such as a long list with no punctuation, are cut between two lines at 400.

The number of lines in the reply says how to put it back (`settleLines`):

- **As many as were sent:** they are put in line for line.
- **Only one:** the lines were a sentence that ran on. The reply's words are laid out over the same lines, each getting its share (`spread` in `lines.ts`). A reply with a line for each sentence of running text is laid out the same way.
- **Any other number,** or only one for a list with bullets or numbers: the lines are halved and each half is sent on its own.

Lines that fail together are halved once, and what fails again keeps its original.

### Long lines are cut

A line over 400 characters is cut at sentence boundaries (`Intl.Segmenter`) into pieces of up to 400 where it can be, sent one by one and joined again (with no spaces in Japanese and Chinese).

`Intl.Segmenter` also ends a sentence after an initial, a short form or a day's number ("Selon A. | Westenholz", "16. | März"), and the model may then drop the name. So Nook doubts an end that follows a word of up to four letters or a number of one or two digits (`endsInDoubt`). It cuts at the last sure end within 400 characters, or else at the next sure one within 800. Failing both, it cuts at a doubtful one.

A single sentence over 400 characters stays whole, up to the 1,200 a request takes. Past 1,200, a text without tags is cut wherever it must be, and one with tags is sent without them (see [Fewer tags go astray](#fewer-tags-go-astray)).

## Checking a reply

A reply checks out when it isn't empty, isn't in the wrong writing system, and was translated. If a reply fails, the text is sent once more, as [for a selection](architecture.md#translate-selection), at a slightly higher temperature, since the same request would get the same reply. The second reply gets the same checks. When it fails too, or a reply was cut short (at the length limit, or by the repetition guard), the text counts as failed and keeps its original, rather than losing the rest of it.

- **Was it translated?** It fails when most of its words are the source's as written and it is still reliably in the source language. Names, the same in every language, aren't reliably in any. A reference to a book or an article always passes, since a good translation of one keeps its title and names (often only "dans" becomes "in"). It is known by having a year and many names, told by their capitals (`likeReference` in `language.ts`), so text in a script without capitals, such as Japanese, never counts as one. In a reply of several lines, every line needs the names.
- **Writing system** (`scripts.ts`). This catches small models drifting into a language they saw a lot in training. A translation may use the target language's script, scripts already in the source, and Latin; a letter from any other script fails it. Where Japanese or Korean was asked for, 20 or more Chinese characters with no kana or Hangul fail it too, unless the reply is a list (items set apart by 、, a middle dot or line breaks, with no sentence punctuation), as Japanese can write a list of names in kanji alone.

Both checks read the reply's words without the tags.

**A copied prompt** (`copiesPrompt` in `translate.ts`). Hy-MT3 now and then copies part of the prompt with a short text full of links. Nook looks for the prompt's own words. It also looks for the sample tags in the prompt's tag rule, which have "…" inside (or "...", as a model may write it) and stay the same even if the model translates the rule. The text is then sent again without tags, and so with no tag rule to copy. If the second reply has them too, the text counts as failed.

## Links and formatting

### Tags

A line with links or other inline formatting is sent with numbered tags around each formatted element, nested as in the page: `<a1>…</a1>` for a link, `<b2>…</b2>` for anything else (bold, italic, a styled span).

The model sees them as real HTML, `<a id=1>…</a>` and `<b id=2>…</b>`, with a worked example in the prompt, and its reply is read back into Nook's tags before any check (`toWire` and `fromWire`). Models have read far more HTML than made-up tags: in Nook Bench E9, Hy-MT3 kept every tag in 99 of 120 sentences this way, and Qwen3.5 4B in 75 against 52 with made-up tags.

The prompt has the tag rule only when a text has tags. It asks the model to translate the words inside a tag like any other and keep the tag around their translation. Asked only to keep tags "exactly as written", small models left linked words untranslated.

### Fewer tags go astray

- An element that only wraps another (a link around a span) is one tag.
- One formatted element around all of a block's text gets no tag. Nor does one around all of a line's text, except a link that the other lines aren't in. The translation still goes inside the element, so a link split by a line break stays a link.
- A `span` that looks like the text around it (same font, colour, spacing and so on, with no tooltip, role, focus, action or icon) gets no tag, as site templates leave them around single brackets and apostrophes. Its text goes with the text around it, and their translation goes in a node outside it. Three kinds keep their tag:
  - a span that holds anything besides text, such as a link or a line break;
  - a span with anything, even a space or a line break, between it and the text next to it;
  - a span that holds only a number, since a page's script may read a count back from it.
- The two parts of an ordinal get no tag of their own (`joinPlain` in `formatting.ts`). Sites set "XXIe" as small capitals and a raised "e"; tagged, the model reads two words and translates both ("22nd" and "th"). The translation goes in as one piece, so the small capitals and the raised ending are gone until Show original. Formatting around the whole ordinal keeps its tag. These keep their tags too, as they may mean something else or would leave something behind:
  - letters that aren't raised, as in a formula;
  - a number in digits in an element of its own, which may be a count;
  - a part with a tooltip, an action, padding or a border of its own, as a badge has;
  - a lone "e" after a year, a price or a decimal, or with no word after it, which may be a note's letter or an exponent.
- A long block is never cut inside a tag. One whose formatting can't be cut around (a piece longer than one request takes) is sent without its tags.
- A text whose own words look like tags, in Nook's spelling or as the model sees them, is sent without any. Other HTML written out as text (`<b>`, `<a href=…>`) doesn't count, so a page about HTML keeps its links.

### Neighbouring links

The model keeps tags, and so the words in them, in the page's order: "physicien" and "allemand" as two links came back as "physicist German". So two or three neighbouring links with only a space between them, each after the first starting with a small letter, are sent as one link (`joinLinks`).

Some neighbouring links are a list or a menu, or can't be told from one, so these stay apart:

- longer runs, and links on separate lines;
- links with code, a picture or a footnote between them, or with other formatting inside one of them;
- links right after a colon, and texts of links alone;
- links in scripts without capitals.

`splitLinks` then gives each link its own words again, found as in [Putting lost tags back](#putting-lost-tags-back). Where that doesn't work for all of them, as when the translation turned the links round, the last one holds the whole phrase and the others are left empty.

### When a reply keeps its tags

A translation keeps its tags only when they are all there, each once, in the same tag and the same order as in the page, with text in each. The page's elements stay where they are, so a reply that swapped two tags (as word order between languages can) can't be put in as written.

Tags the model wrote in another case, with spaces or with quotes (`<A id="1">`) count as Nook's. A closing tag closes the latest open tag of its name, as in HTML, and one with nothing to close stays as text.

### When it can't keep them

Nook does the first of these that fits. The first one applies even to a reply that kept every tag:

1. **Sent again without tags, for a broken tag:** when the reply has more `<` or `>` outside its tags than the source (`strayBrackets`). The extra ones are left from a mangled tag, and would show on the page.
2. **Put back at once** (`repairTags`): a dropped tag whose words came through unchanged (a name or a number, occurring once as whole words) goes back around them. So does a footnote's number (see below).
3. **Sent again without tags, for lost words:** when the reply kept some tags but left out both ends of another with words in it, or left one empty. It may have dropped those words with the tag (`droppedWords`).
4. **Stripped:** any other, such as one that swapped two tags. A reply with no tags at all, or a tag left unclosed, most likely kept its words, so the translation goes in as plain text.

A text sent again counts as failed if its second reply fails too.

**Footnotes.** A footnote's number stands right against the word before it, and without its tag reads as part of that word ("Nippur18"). It is found by how it stood in the page's text (`findNotes`), and stays without its link when it could be another number, such as the "2" of "km2".

### Putting lost tags back

A translation that went in without its tags gets them put back where it can, as Wikipedia's Content Translation does (`placeTags`):

- Once all the page's text has been translated, the words of each lost tag go to the model on their own, in background requests. They go one at a time, which leaves room for a second request if the page adds text. A number or sign that stands in the translation as it is, such as a footnote's, isn't sent, as it would only come back the same; a text that lost only such tags gets them back before it goes in the page.
- Each tag goes around its words' translation (or the words as they were, for a name) where that occurs exactly once as whole words, keeping as many as come in the tags' order. A footnote's number is found as above, and so is the word right before it.
- A tag that can't be placed stays empty, so the translation's text never changes. The block is written again with the tags that came back.

Until this is done the indicator says "Formatting…" with its own progress. Closing the indicator stops it.

## Writing the translation

Each line of a block is put in on its own, so one that lost its tags doesn't cost the others theirs. The whitespace around the original is kept.

- **With its tags,** a translation goes into the same elements: the text between each pair of tags into the first text node there, the others emptied, so links keep working and bold stays bold. Where the translation has text with no node to hold it (words between two links that had none), a text node is added there.
- **Without tags,** a line with one text node gets its translation in that node. A line with several keeps them, emptied, and gets the translation in one new text node placed directly in the block, before the first of them, outside any bold or link, so the whole line doesn't turn bold or into a link.
- **Over a line break:** where a bold or linked element runs over one, text with no node of its own goes inside that element instead, since a node next to it would show on the wrong line.
- **Moved elements:** a block whose elements the page moved or replaced while it was out for translation gets its translation as plain text.

### The page's own spaces

Between its words, a page can have spaces that are text nodes of their own; French Wikipedia puts a no-break space in most quotes and before most colons. Left in place among emptied text they would pile up in front of the next link, since no-break spaces don't collapse.

So such a space stays only where the translation has a space in that spot, or where the model seems to have lost it (between two tags, two words, or a full stop and a word). The others are emptied until Show original (`settleSpaces`). These are left alone:

- spaces at the ends of a line or of a formatted element, which may indent it;
- spaces that do more than part two words: several in a row that don't collapse, as in a blank to fill in, or one alone in a link or in an element with a background or border;
- every space next to one of those, to code or to a picture.

A translation without its tags goes in as one piece that already has its spaces. So all the page's spaces between that line's words are emptied, apart from the last two kinds above.

## Show original

Each node's original text goes back and the nodes Nook added are removed. Nothing is rebuilt, so the page's elements, listeners and state are as they were. A page that calls `normalize()` removes emptied nodes; Show original puts an emptied space back when the nodes on either side still touch.

## Pages that change

A `MutationObserver` picks up text the page adds while it is translated, and translates it. Nook's own changes don't count: records already queued are handled just before each of its writes, and those its write makes are dropped.

- **The page rewrites a block's text,** or replaces one of its text nodes (as frameworks do on re-render): Nook lets go of that block. Its other nodes go back to the original, and the whole block is translated again with the page's new text.
- **The page writes into a node Nook added:** the node is the page's from then on and stays. When it held the whole translation (the plain-text fallback, with the block's own nodes emptied), nothing else is put back either.
- **After Cancel or a failure,** the observer keeps watching while anything is translated, so Show original never writes an old original over text the page has changed since.
- **Clocks and counters:** a text node the page rewrites more than three times, or an element whose text it replaces more than three times, is left as the page wrote it.

## Feedback

**In the page.** Blocks being translated pulse gently (their opacity, through the Web Animations API, so no style is added to the page), then fade in their translation. With reduced motion they are dimmed instead, and the translation appears without a fade.

**The indicator** is a small popover in the page's corner, in a closed shadow root like the bubble (both are built on `extension/core/panels/panel.ts`). It shows a progress bar and offers Cancel while translating, and Show original after.

- **Status.** The line changes only when the work does: waiting for a download, loading the model, translating, formatting, done, or stopped. Each change is announced to screen readers with `ariaNotify` (a live region made with its first text often isn't announced), followed by "Actions available" when its button shows. While the model loads, the status says so and the bar shows the loading.
- **Focus.** When the indicator or bubble closes, focus goes back to where it was before it moved into the panel. When the indicator's button hides while focused, focus moves to its close button.
- **Cancel and close.** Cancel keeps what is translated so far. Closing the indicator while translating stops translating too; once done, closing it leaves the translation, which the menu still restores. Picking Translate page again replaces the indicator rather than stacking another.
- **A missing model** opens the setup page, as for a selection.
