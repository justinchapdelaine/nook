import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { openBubble } from "./bubble";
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

/** Opens a bubble at `anchor` and returns its panel element, reached through a shadow root left open for the test. */
function openTestBubble(anchor: DOMRect, onClose = () => {}) {
  const attach = Element.prototype.attachShadow;
  let root: ShadowRoot | undefined;
  Element.prototype.attachShadow = function (init) {
    root = attach.call(this, { ...init, mode: "open" });
    return root;
  };
  try {
    const view = openBubble(anchor, onClose);
    return { view, panel: root?.querySelector(".bubble") as HTMLElement };
  } finally {
    Element.prototype.attachShadow = attach;
  }
}

test("the bubble's width doesn't follow the web page's root font size", () => {
  const widths = ["10px", "24px"].map((size) => {
    document.documentElement.style.fontSize = size;
    const { view, panel } = openTestBubble(new DOMRect(16, 16, 0, 0));
    view.setText("word ".repeat(200));
    const width = panel.getBoundingClientRect().width;
    view.close();
    return width;
  });
  document.documentElement.style.fontSize = "";
  expect(widths[0]).toBe(widths[1]);
});

test("the bubble stays clear of the page's scrollbar", async () => {
  document.body.style.blockSize = "5000px";
  document.body.style.inlineSize = "5000px";
  try {
    // The test only means something where the scrollbar takes room.
    expect(document.documentElement.clientWidth).toBeLessThan(innerWidth);
    const { view, panel } = openTestBubble(new DOMRect(innerWidth - 4, 16, 0, 0));
    view.setText("word ".repeat(200));
    // It is placed again once its new size is observed, a frame later.
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
    const { right } = panel.getBoundingClientRect();
    view.close();
    expect(right).toBeLessThanOrEqual(document.documentElement.clientWidth - 8);
  } finally {
    document.body.removeAttribute("style");
  }
});

test("Escape closes the bubble, unless the page used it first", async () => {
  let closed = false;
  // Nook looks once the page has had its turn, a task later.
  const press = async () => {
    await userEvent.keyboard("{Escape}");
    await new Promise((resolve) => setTimeout(resolve));
  };
  const usesEscape = (event: KeyboardEvent) => event.preventDefault();
  // A page that stops every key press it sees, without using it.
  const stopsKeys = (event: KeyboardEvent) => event.stopPropagation();
  document.addEventListener("keydown", usesEscape);
  const { view } = openTestBubble(new DOMRect(16, 16, 0, 0), () => {
    closed = true;
  });
  try {
    await press();
    expect(closed).toBe(false);
    document.removeEventListener("keydown", usesEscape);
    document.addEventListener("keydown", stopsKeys, true);
    await press();
    expect(closed).toBe(true);
  } finally {
    document.removeEventListener("keydown", usesEscape);
    document.removeEventListener("keydown", stopsKeys, true);
    view.close();
  }
});
