// Brief feedback on the toolbar icon's badge: a short text that clears
// itself after a few seconds.

const SHOW_MS = 4000;
// From Nook's palette (core/theme/tokens.css): the brand indigo, the muted
// text and the danger colours of the light scheme, each at least 6:1 with
// the white badge text. The badge API takes plain colours, not CSS tokens;
// core/theme/tokens.test.ts checks these stay in the palette.
const COLORS = { done: "#2f3a8f", info: "#685d50", error: "#a3332a" } as const;

let clearTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Shows `text` (up to about 4 characters) on the badge, and `title` as the
 * icon's tooltip for the same time, so the result can also be read in full.
 */
export async function flashBadge(text: string, title: string, tone: keyof typeof COLORS): Promise<void> {
  const shown = showBadge(text, title, tone);
  // Set before awaiting, so a showBadge or flashBadge that starts meanwhile
  // replaces this timer rather than leaving it to clear the newer badge.
  // A timer is enough here: the service worker stays alive well past a few
  // seconds after an event, and if it stops first the badge is cleared on the
  // next start (see clearBadge).
  clearTimer = setTimeout(() => void clearBadge(), SHOW_MS);
  await shown;
}

/** Shows `text` until the next flashBadge or clearBadge, for work that takes a few seconds. */
export async function showBadge(text: string, title: string, tone: keyof typeof COLORS = "info"): Promise<void> {
  clearTimeout(clearTimer);
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ color: COLORS[tone] }),
    chrome.action.setBadgeTextColor({ color: "#ffffff" }),
    chrome.action.setBadgeText({ text }),
    chrome.action.setTitle({ title: `Nook: ${title}` }),
  ]);
}

export async function clearBadge(): Promise<void> {
  const title = chrome.runtime.getManifest().action?.default_title ?? "Nook";
  await Promise.all([chrome.action.setBadgeText({ text: "" }), chrome.action.setTitle({ title })]);
}
