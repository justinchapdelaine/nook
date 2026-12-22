import { describe, expect, it } from "vitest";
import { cluster, cosineDistances } from "./cluster";

describe("cosineDistances", () => {
  it("is 0 for the same direction, whatever the length, and 1 for unrelated vectors", () => {
    const [first, second, third] = cosineDistances([
      [1, 0],
      [3, 0],
      [0, 2],
    ]);
    expect(first).toEqual([0, 0, 1]);
    expect(second?.[0]).toBe(0);
    expect(third).toEqual([1, 1, 0]);
  });
});

describe("cluster", () => {
  // Points on a line: 0, 1, 2 and 10.
  const line = [0, 1, 2, 10].map((a) => [0, 1, 2, 10].map((b) => Math.abs(a - b)));

  it("joins the closest clusters until none are under the cutoff", () => {
    expect(cluster(line, "average", 1.6)).toEqual([[0, 1, 2], [3]]);
    expect(cluster(line, "average", 1.2)).toEqual([[0, 1], [2], [3]]);
    expect(cluster(line, "average", 100)).toEqual([[0, 1, 2, 3]]);
  });

  it("measures by the farthest pair with complete linkage", () => {
    expect(cluster(line, "complete", 1.6)).toEqual([[0, 1], [2], [3]]);
    expect(cluster(line, "complete", 2.1)).toEqual([[0, 1, 2], [3]]);
  });

  it("keeps every item apart at a cutoff of 0, and takes an empty list", () => {
    expect(cluster(line, "average", 0)).toEqual([[0], [1], [2], [3]]);
    expect(cluster([], "average", 1)).toEqual([]);
  });
});
