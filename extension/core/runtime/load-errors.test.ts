import { describe, expect, it } from "vitest";
import { HostError } from "./engine";
import { explainLoadError } from "./load-errors";

const named = (name: string, message = "") => Object.assign(new Error(message), { name });
const codeOf = (error: unknown) => (explainLoadError(error) as HostError).code;

describe("explainLoadError", () => {
  it("names the failures a user can do something about", () => {
    expect(codeOf(named("DeviceLostError", "lost while loading"))).toBe("gpu-memory");
    expect(codeOf(new DOMException("quota", "QuotaExceededError"))).toBe("no-space");
    expect(codeOf(new TypeError("Failed to fetch"))).toBe("network");
    expect(codeOf(new TypeError("Request failed"))).toBe("network");
    expect(codeOf(new Error("Network response was not ok"))).toBe("network");
  });

  it("passes anything else on as it was", () => {
    const bug = new TypeError("Cannot read properties of undefined");
    expect(explainLoadError(bug)).toBe(bug);
    const known = new HostError("no-webgpu", "none");
    expect(explainLoadError(known)).toBe(known);
    expect(explainLoadError("text")).toBe("text");
  });
});
