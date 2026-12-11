import { expect, test } from "vitest";
import { loadAdvice } from "./load-advice";

test("disk space advice includes the sizes when given, and reads well without them", () => {
  expect(loadAdvice("no-space", "the model needs 1.1 GB and 0.5 GB is free")).toBe(
    "There isn't enough free disk space: the model needs 1.1 GB and 0.5 GB is free. Free some space and try again.",
  );
  expect(loadAdvice("no-space")).toBe("There isn't enough free disk space. Free some space and try again.");
});

test("other failures get no advice", () => {
  expect(loadAdvice(undefined, "boom")).toBeUndefined();
});
