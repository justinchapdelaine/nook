// The toolbar menu: what a left click on Nook's icon opens. It offers the
// same actions as the icon's right-click menu and hands each to the service
// worker, which reports the result on the badge, as it does for the menus.
import type { NookMessage } from "../../core/messages";
import { isTabAction } from "../../core/messages";

const logError = (error: unknown) => console.error("Nook: menu action failed", error);
const send = (message: NookMessage) => void chrome.runtime.sendMessage(message).catch(logError);

for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-run]")) {
  button.addEventListener("click", () => {
    const action = button.dataset.run;
    // Sent straight from the click: a tab action may first ask for tab access,
    // which needs the click to still count as a user gesture.
    if (isTabAction(action)) send({ type: "tabs:run", action });
    else if (action === "translate-page") send({ type: "page:translate" });
    else if (action === "settings") chrome.runtime.openOptionsPage().catch(logError);
    // The badge shows the result; the menu has done its job.
    window.close();
  });
}

// Each action's shortcut next to it, as the user set them; none when unset.
const commands = await chrome.commands.getAll();
for (const key of document.querySelectorAll<HTMLElement>("kbd[data-command]")) {
  const shortcut = commands.find((command) => command.name === key.dataset.command)?.shortcut;
  if (shortcut) key.textContent = shortcut;
}
