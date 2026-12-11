import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { openIndicator } from "./indicator";
import { openPanel } from "./panel";

afterEach(() => {
  document.body.innerHTML = "";
});

const pageButton = () => {
  const button = document.body.appendChild(document.createElement("button"));
  button.focus();
  return button;
};

test("closing a panel gives focus back to where it came from", () => {
  const before = pageButton();
  const panel = openPanel("test", "Test", "", () => {});
  panel.closeButton.focus();
  expect(document.activeElement).not.toBe(before);
  panel.close();
  expect(document.activeElement).toBe(before);
});

test("closing a panel that doesn't have focus leaves focus alone", () => {
  const panel = openPanel("test", "Test", "", () => {});
  panel.closeButton.focus();
  const elsewhere = pageButton();
  panel.close();
  expect(document.activeElement).toBe(elsewhere);
});

test("hiding the indicator's focused button moves focus to its close button, so closing still gives it back", async () => {
  const before = pageButton();
  const indicator = openIndicator(() => {});
  indicator.setAction({ label: "Cancel", run: () => indicator.setAction(undefined) });
  // Tab order runs from the page's button to the indicator's action button, which Enter presses.
  await userEvent.tab();
  expect(document.activeElement).not.toBe(before);
  await userEvent.keyboard("{Enter}");
  indicator.close();
  expect(document.activeElement).toBe(before);
});

test("the indicator's announcements say when it has a button", () => {
  const said: string[] = [];
  const indicator = openIndicator(() => {});
  // The panel sits in a closed shadow root, so catch announcements on every element.
  const proto = HTMLElement.prototype as HTMLElement & { ariaNotify?(text: string): void };
  const original = proto.ariaNotify;
  proto.ariaNotify = (text: string) => void said.push(text);
  try {
    indicator.setStatus("Translating the page…");
    indicator.setAction({ label: "Cancel", run: () => {} });
    indicator.setStatus("Translating from French…");
  } finally {
    proto.ariaNotify = original;
    indicator.close();
  }
  expect(said).toEqual(["Translating the page…", "Translating from French… Actions available."]);
});
