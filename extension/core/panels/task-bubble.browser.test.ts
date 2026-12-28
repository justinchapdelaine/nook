import { afterEach, expect, test, vi } from "vitest";
import { closeTaskBubble, openTaskBubble } from "./task-bubble";

afterEach(() => {
  closeTaskBubble();
  vi.restoreAllMocks();
});

test("the status from before a load comes back once the model has loaded", () => {
  const attach = vi.spyOn(Element.prototype, "attachShadow");
  const bubble = openTaskBubble(undefined, "Nook summary");
  const root = attach.mock.results[0]?.value as ShadowRoot;
  bubble.setStatus("Reading part 1 of 3…", true);
  bubble.loading(undefined);
  expect(root.textContent).toContain("Waiting for Nook's AI model to finish downloading…");
  bubble.loading(0.5);
  expect(root.textContent).toContain("Loading the model… 50%");
  bubble.loading(1);
  expect(root.textContent).toContain("Reading part 1 of 3…");
  expect(root.textContent).not.toContain("Loading the model");
});
