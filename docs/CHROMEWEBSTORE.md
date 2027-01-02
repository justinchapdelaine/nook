# Chrome Web Store listing: Nook

Last updated: 2027-01-01

What the Chrome Developer Dashboard asks for, ready to paste. Every PR that adds or widens a permission updates its justification here. What is left to do before the first submission is under [Before submitting](#before-submitting).

## Store listing

**Name:** Nook (matches the manifest)

**Single purpose:** Organize the tabs in a window, and translate and summarize web pages, with language models that run on the user's device.

**Short description (132 characters at most, matches the manifest):** Tab tools, translation and summaries that run only on your device.

**Category:** Tools (in the Productivity group, which can't be picked itself)

**Primary language:** English

**Detailed description** (plain text; the store drops Markdown):

```text
Nook translates and summarizes web pages and tidies your tabs with language models that run on your own computer. The text you translate or summarize and your tabs never leave your device.

FEATURES
• Translate selection: select text on any page and pick Translate selection from the right-click menu, or press Alt+Shift+L. The translation appears just under the text.
• Translate page: translate a whole page in place, keeping its links and layout. Pick it again to see the original at once.
• Summarize: a short summary of the selected text, or of the article on the page, in your language, just under the text or in the page's corner. Long articles are read in parts.
• Group tabs: sorts the tabs in a window into named, coloured tab groups by topic. Without the models, it groups them by site.
• Close duplicates: closes tabs showing the same page, keeping one of each. Pinned tabs are never closed.
• Undo last change: puts back the tabs the last grouping moved or the last cleanup closed.

HOW TO USE
1. Nook opens a short setup when installed. Choose a model and press Next to download it, while the setup shows how to use Nook. The download holds three models: one that translates, one that writes summaries, and a small one that groups tabs. That is about 2.3 GB in all, or 3.6 GB with the larger summary model and 1.6 GB with the lighter one. This is a one-time download.
2. Click Nook's toolbar icon for its menu: Translate page, Summarize page and the tab tools. They are also on the right-click menus of a page and a tab.
3. Change the language to translate and summarize into, the shortcuts and the sites where translation is off in Settings.

LANGUAGES
Translation was measured for French, German, Spanish, Vietnamese, Ukrainian, Polish, Japanese, Chinese and Tagalog. Other languages haven't been measured. Single words, such as those on a button, are translated less reliably than sentences.

REQUIREMENTS
Translation, summaries and grouping by topic need a graphics card the browser can use through WebGPU, with about 2.5 GB of free graphics memory (about 4 GB for the larger summary model, or 5 GB on graphics cards without 16-bit shader support). The tab tools work on any computer.

PRIVACY
Nook has no accounts, analytics or ads. Downloading the models is the only time it uses the network. Pages, selections, tab titles and addresses are read only when you use a feature, are processed on your device, and are never sent anywhere.

PERMISSIONS
• "View and manage your tab groups": shown when you install Nook. Group tabs needs it to make and name tab groups.
• "Read your browsing history": asked the first time you use a tab tool, to read the addresses and titles of your open tabs, and of tabs you closed recently so Undo can bring back the right ones. The browser may then list it as "on all your signed-in devices", but Nook reads only the tabs on this one. You can turn it off in Settings.
• Nook reads a page only when you pick Translate or Summarize on it.

SUPPORT
Report a problem or ask a question at https://github.com/justinchapdelaine/nook/issues
```

**Privacy policy URL:** https://github.com/justinchapdelaine/nook/blob/main/PRIVACY.md

**Support URL:** https://github.com/justinchapdelaine/nook/issues

## Permissions justification

Installing Nook shows one warning, "View and manage your tab groups", from `tabGroups`. The first tab tool asks for `tabs`, and that prompt says "Read your browsing history". Once it is granted, `tabs` and `sessions` together make the browser's page about the extension say "Read your browsing history on all your signed-in devices". Nook reads only this device's tabs. The other permissions show no warning.

The manifest asks for no host permissions. Nook reads a web page only when the user picks *Translate selection*, *Translate page*, *Summarize selection* or *Summarize page* on it, through `activeTab`: the selected text, or the page's text.

| Permission | Type | Justification |
| --- | --- | --- |
| `contextMenus` | permissions | Adds Nook's commands to right-click menus: Group tabs, Close duplicates and Undo last change on the browser's tabs, Translate selection and Summarize selection on web pages when text is selected, and Translate page and Summarize page on web pages. Together with the toolbar menu, these are the main way to use Nook. |
| `storage` | permissions | Keeps Nook's settings (the language for translations and summaries, the model, sites where translation is off, and how long a model stays loaded) and a record of the last tab change (which tabs were grouped or closed, and where they were) for the current browser session, so Undo last change can put them back. Nothing stored leaves the device, and the undo record is cleared when the browser closes. |
| `tabGroups` | permissions | Group tabs creates tab groups named after each topic (or each site, when it can't group by topic), adds tabs to an existing group, and removes them again on undo. |
| `sessions` | permissions | Undo last change reopens tabs that Close duplicates closed from the browser's recently closed list, so they come back with their back and forward history. Nook reads that list only when it closes duplicates or undoes that, to find the tabs it closed itself. |
| `publicSuffix` | permissions | Group tabs puts tabs from the same site together, for example news.bbc.co.uk and www.bbc.co.uk, by asking the browser for each address's registrable domain. |
| `tabs` | optional_permissions | Not granted at install. Asked for the first time the user runs a tab tool. Nook reads the addresses and titles of the tabs in the current window to find tabs showing the same page and to group tabs by site or by topic. Addresses are compared, and titles and addresses sorted into topics by the on-device models, on the device; neither is sent anywhere. |
| `activeTab` | permissions | When the user picks Translate selection, Translate page, Summarize selection or Summarize page from a right-click menu or Nook's toolbar menu, or presses a shortcut, Nook gets access to that one tab, until the tab closes or goes to another site, to read the selected text and show its translation or summary under it, to translate the page's text in place and put the original back on request, or to read the page's article and show its summary. Nook has no access to pages otherwise. |
| `scripting` | permissions | Translate and Summarize add Nook's page script, which reads the text and shows the result, to the page the user is on, only after the user picks one of them there. Nothing is added to pages in advance. |
| `offscreen` | permissions | The on-device models, used for translation, summaries and grouping tabs by topic, run in a hidden extension page, which keeps them loaded between uses. Nook closes that page after a period without use (10 minutes by default) to free the graphics card's memory. |
| `unlimitedStorage` | permissions | The model that translates is about 1.0 GB, the one that writes summaries about 1.1 GB (2.4 GB for the larger one, 0.45 GB for the lighter one) and the one that finds related tabs about 0.2 GB, downloaded once when the user agrees on the setup or settings page. This keeps the browser from deleting them to make room, which would mean downloading them again. The user can delete them from the settings page. |

## Privacy and data use

The full policy is [PRIVACY.md](../PRIVACY.md). For the dashboard's privacy practices tab:

**Data use disclosure:** tick *Web history* (tab addresses and titles, read when a tab tool runs) and *Website content* (page text, read when the user translates or summarizes). Nook uses both only on the device, for the feature the user picked, and sends neither anywhere. They are ticked anyway because the store's [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) asks extensions to disclose data they handle even when it never leaves the device. Nook handles none of the other listed types on purpose, though a page's text can contain anything. Then tick the three certifications: no selling or transferring data to third parties, no use or transfer for purposes unrelated to the single purpose, and no use or transfer to determine creditworthiness or for lending.

**Remote code:** No. All JavaScript and WebAssembly, including the models' program code, ships in the package. Only the models' weights, tokenizers and configuration, which are data, are downloaded.

**Network use.** The only network requests Nook makes download the models' files from Hugging Face (huggingface.co), after the user presses Next on the setup page or Download on the settings page. Both state the size. Each file is downloaded once, and again only if the user deletes the models and downloads them again. No page text, tab title, address or setting is ever sent.

## Graphics and assets

- **Icon:** done. `extension/assets/icon.svg`, rendered by `scripts/make-icons.ts` to 16, 32, 48 and 128 pixels; the 128 pixel icon has its artwork at 96 pixels with clear space around it, as the store asks.
- **Screenshots (1280 by 800, at least one):** still to take, on a machine with a graphics card, since they must show real translations: a translated article with the corner indicator, a selection bubble, a window after Group tabs, and the setup page's first step.
- **Small promo tile (440 by 280):** optional; not made.

## Version history

Nothing has been submitted yet. Add a row for each version sent to the store, newest first.

| Version | Date | Changes | Status |
| --- | --- | --- | --- |

## Review notes

- The keyboard shortcuts need no permission. Four are set from the start: Alt+Shift+L (Translate selection), Alt+Shift+G (Group tabs), Alt+Shift+D (Close duplicates) and Alt+Shift+U (Undo last change). Translate page and Summarize have none until the user picks one.
- The extension page content security policy allows `'wasm-unsafe-eval'` because the on-device model's code is WebAssembly, compiled at run time. Those files ship inside the package (`model-libs/`); none is fetched from the network.
- To test translation: pick a model on the setup page that opens on install and press Next to download it, then select text on any page and pick Translate selection, or right-click a page and pick Translate page (pick it again to see the original).
- To test summaries: with the models downloaded, open an article, click Nook's toolbar icon and pick Summarize page, or select a few paragraphs and pick Summarize selection from the right-click menu.
- To test grouping by topic: with the models downloaded, open a few tabs on different subjects and click Nook's toolbar icon and pick Group tabs.
- A new install opens Nook's setup page once. It opens again only when the user asks for something that needs a model that isn't downloaded.

## Before submitting

The store's review checklist, last checked against the 0.12.0 code and store zip on 2027-01-01:

- [x] Manifest V3, version above any published one, name and short description match this file, description under 132 characters.
- [x] The store zip (`npm run zip`) holds only the built extension: no source maps, tests, sources or this file.
- [x] Minimal permissions: no host permissions, `activeTab` for pages, and `tabs` optional. Every permission is justified above, and none is unused.
- [x] No remote code: the models' program code ships in `model-libs/`; only their data files are downloaded.
- [x] Listing copy is specific, makes no claim the extension doesn't meet (it says which languages were measured), and names no other company or product.
- [x] The privacy policy and the disclosure above describe the same data: what Nook reads, that it stays on the device, and the model download.
- [x] Fails gracefully: no WebGPU, too little graphics memory, a full disk, a lost connection and browser pages that can't be scripted all give a plain message, and the tab tools work without the model.
- [ ] Screenshots, taken on a machine with a graphics card (see Graphics and assets).
- [ ] Open the privacy policy URL, signed out, to check it loads.
- [ ] Read the store's current policies against this file. Check the data types to tick, whether the privacy policy needs the store's "Limited Use" statement, and whether tab tools, translation and summaries together count as a single purpose, the likeliest reason for a rejection.
- [ ] A monitored contact email on the developer account.
- [ ] A last manual pass in Helium and Chrome on the release zip.
- [ ] Third-party license notices in the package for the bundled libraries: WebLLM with its runtime, tokenizer and grammar packages, and Mozilla Readability (all Apache-2.0), and loglevel (MIT). The build strips them from the code.
