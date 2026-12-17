// The toolbar menu: what a left click on Nook's icon opens. It offers
// Translate page, Summarize page and the tab actions and hands each to the service worker,
// which reports the result on the badge, as it does for the right-click menus.
import { isTabAction, type NookMessage } from "../../core/messages";

const logError = (error: unknown) => console.error("Nook: menu action failed", error);

function run(action: string | undefined): Promise<unknown> {
  // Sent straight from the click, with nothing awaited first: a tab action may
  // ask for tab access, which needs the click to still count as a user gesture.
  if (isTabAction(action))
    return chrome.runtime.sendMessage({ type: "tabs:run", action, reply: "received" } satisfies NookMessage);
  if (action === "translate-page") return chrome.runtime.sendMessage({ type: "page:translate" } satisfies NookMessage);
  if (action === "summarize") return chrome.runtime.sendMessage({ type: "page:summarize" } satisfies NookMessage);
  if (action === "settings") return chrome.runtime.openOptionsPage();
  return Promise.resolve();
}

const buttons = document.querySelectorAll<HTMLButtonElement>("button[data-run]");
for (const button of buttons) {
  button.addEventListener("click", async () => {
    for (const each of buttons) each.disabled = true;
    // Closing the menu ends its page, so it waits until the action has been
    // handed over. The badge shows the result.
    await run(button.dataset.run).catch(logError);
    window.close();
  });
}

// Each action's shortcut next to it, as the user set them; none when unset.
const commands = await chrome.commands.getAll();
for (const button of buttons) {
  const shortcut = commands.find((command) => command.name === button.dataset.run)?.shortcut;
  const key = button.querySelector("kbd");
  if (shortcut && key) key.textContent = shortcut;
}
