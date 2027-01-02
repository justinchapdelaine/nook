# Nook privacy policy

Last updated: 2027-01-01

Nook is a browser extension with tab tools, translation and summaries that run on your own device. It reads your tabs and pages only on your device, to do what you ask, and never sends, sells or shares them. It has no accounts, analytics, advertising or error reporting.

## What Nook reads, and when

- **Your tabs' addresses and titles**, when you use a tab tool (Group tabs, Close duplicates, Undo last change), and only after you allow Nook to read your tabs. Nook uses them to find tabs showing the same page and to group tabs by site or by topic. Close duplicates and Undo last change also read the browser's list of recently closed tabs, so undo brings back only the tabs Nook closed. To group by topic, Nook gives the titles and addresses of your tabs, including tabs already in a group, to the models running on your device.
- **The text you select, or the text of the page**, when you pick Translate selection, Translate page, Summarize selection or Summarize page, or press a shortcut, on that page. Nook translates or summarizes it on your device and shows the result on the page. Before translating, it also checks the page's address against the sites where you turned translation off. Nook has no access to pages otherwise.

None of this is sent anywhere.

## What Nook keeps

Everything Nook keeps stays in your browser on this device:

- **Settings:** the language for translations and summaries, the model you chose for summaries, the sites where translation is off, and how long a model stays loaded.
- **The last tab change** (which tabs were grouped or closed, and where they were), so Undo last change can put them back. It is cleared when the browser closes.
- **The models' files**, downloaded when you agree on the setup or settings page. You can delete them in the settings.

Translations are kept only while the translated page is open, and a summary only while it shows. Removing Nook removes everything it kept.

## Network use

The only network requests Nook makes download the models' files from Hugging Face (huggingface.co), after you press Next on the setup page or Download on the settings page. Both show the size. Each file is downloaded once, and again only if you delete the models and download them again. Like any download, the request shows Hugging Face your IP address and browser; Nook sends nothing else with it. See [Hugging Face's privacy policy](https://huggingface.co/privacy). Nook's own code, including the models' program code, ships inside the extension and is never downloaded.

## Changes

If what Nook reads, keeps or sends ever changes, this page changes first, with a new date at the top, and the change is noted in the extension's release notes.

## Contact

Questions about this policy go to the issue tracker at https://github.com/justinchapdelaine/nook/issues.
