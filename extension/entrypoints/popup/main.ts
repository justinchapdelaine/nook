// The toolbar menu: what a left click on Nook's icon opens. It offers the
// same actions as the icon's right-click menu and hands each to the service
// worker, which reports the result on the badge, as it does for the menus.
import type { NookMessage } from "../../core/messages";
import { isTabAction } from "../../core/messages";

const logError = (error: unknown) => console.error("Nook: menu action failed", error);

function run(action: string | undefined): Promise<unknown> {
  // Sent straight from the click, with nothing awaited first: a tab action may
  // ask for tab access, which needs the click to still count as a user gesture.
  if (isTabAction(action)) return chrome.runtime.sendMessage({ type: "tabs:run", action } satisfies NookMessage);
  if (action === "translate-page") return chrome.runtime.sendMessage({ type: "page:translate" } satisfies NookMessage);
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
for (const key of document.querySelectorAll<HTMLElement>("kbd[data-command]")) {
  const shortcut = commands.find((command) => command.name === key.dataset.command)?.shortcut;
  if (shortcut) key.textContent = shortcut;
}
