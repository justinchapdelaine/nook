import { expect, test, vi } from "vitest";
import { inSteps } from "./host";

/** A request that waits until it is answered or cancelled. */
function pending(): { result: Promise<string>; cancel: () => void; answer(text: string): void } {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  return { result: promise, cancel: vi.fn(() => reject(new Error("stopped"))), answer: resolve };
}

test("a task of several requests gives its result, and a cancel stops the request under way", async () => {
  const [first, second] = [pending(), pending()];
  const task = inSteps(async (step) => `${await step(() => first)} ${await step(() => second)}`);
  first.answer("one");
  await first.result;
  // Lets the second request start.
  await new Promise((resolve) => setTimeout(resolve));
  task.cancel();
  await expect(task.result).rejects.toThrow("stopped");
  expect(first.cancel).not.toHaveBeenCalled();
  expect(second.cancel).toHaveBeenCalledOnce();
});

test("a cancel between two requests keeps the next one from starting", async () => {
  const gap = Promise.withResolvers<void>();
  const next = vi.fn(pending);
  const task = inSteps(async (step) => {
    await gap.promise;
    return step(next);
  });
  task.cancel();
  gap.resolve();
  await expect(task.result).rejects.toMatchObject({ reason: "cancelled" });
  expect(next).not.toHaveBeenCalled();
});
