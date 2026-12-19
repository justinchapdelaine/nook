import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { openBubble } from "./bubble";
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

/** Opens a bubble at `anchor` and returns its panel element, reached through a shadow root left open for the test. */
function openTestBubble(anchor: DOMRect, onClose = () => {}) {
  const attach = Element.prototype.attachShadow;
  let root: ShadowRoot | undefined;
  Element.prototype.attachShadow = function (init) {
    root = attach.call(this, { ...init, mode: "open" });
    return root;
  };
  try {
    const view = openBubble(anchor, "Test", onClose);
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

test("a click elsewhere closes a bubble by a selection, but not a pinned one", async () => {
  const closed: string[] = [];
  const anchored = openTestBubble(new DOMRect(16, 16, 0, 0), () => closed.push("anchored"));
  await userEvent.click(document.body, { position: { x: 300, y: 300 } });
  expect(closed).toEqual(["anchored"]);
  anchored.view.close();
  const pinned = openBubble(undefined, "Test", () => closed.push("pinned"));
  await userEvent.click(document.body, { position: { x: 300, y: 300 } });
  expect(closed).toEqual(["anchored"]);
  pinned.close();
});

test("lines starting with a bullet show as a list, and a growing last line only changes its text", () => {
  const { view, panel } = openTestBubble(new DOMRect(16, 16, 0, 0));
  const lines = panel.querySelector(".lines") as HTMLElement;
  view.setLines("The gist.\n• One point");
  const item = lines.querySelector("li")?.firstChild;
  view.setLines("The gist.\n• One point that goes on");
  expect(lines.querySelector("li")?.firstChild).toBe(item);
  view.setLines("The gist.\n• One point that goes on\n\n• Two");
  expect([...lines.children].map((child) => child.tagName)).toEqual(["P", "UL"]);
  expect([...lines.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["One point that goes on", "Two"]);
  view.close();
});

test("panels in the corner stack upward without covering each other, and move down when one closes", () => {
  const style = ".test { position: fixed; inset: auto 16px auto auto; block-size: 40px; }";
  const first = openPanel("test", "First", style, () => {}, { inCorner: true });
  const second = openPanel("test", "Second", style, () => {}, { inCorner: true });
  expect(first.panel.style.bottom).toBe("16px");
  expect(second.panel.style.bottom).toBe(`${16 + first.panel.offsetHeight + 8}px`);
  // Stacked, they share one width; alone, a panel is as wide as its content.
  expect(first.panel.offsetWidth).toBe(second.panel.offsetWidth);
  first.close();
  expect(second.panel.style.bottom).toBe("16px");
  expect(second.panel.classList.contains("stacked")).toBe(false);
  second.close();
});
