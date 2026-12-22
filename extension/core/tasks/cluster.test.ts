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

/** How far apart points on a line are. */
const distancesOf = (points: number[]) => points.map((a) => points.map((b) => Math.abs(a - b)));

describe("cluster", () => {
  // Points on a line: 0, 1, 2 and 10.
  const groups = (cutoff: number) => cluster(distancesOf([0, 1, 2, 10]), cutoff).map((each) => each.items);

  it("joins the closest clusters until none are under the cutoff", () => {
    expect(groups(1.6)).toEqual([[0, 1, 2], [3]]);
    expect(groups(1.2)).toEqual([[0, 1], [2], [3]]);
    expect(groups(100)).toEqual([[0, 1, 2, 3]]);
  });

  it("measures by the mean over every pair, however the clusters were built up", () => {
    // Joined step by step: {0, 1} and {4, 5} are 4 apart on average, and then {20} is 17.5 from the four.
    const spread = distancesOf([0, 1, 4, 5, 20]);
    expect(cluster(spread, 4)).toHaveLength(3);
    expect(cluster(spread, 4.1).map((each) => each.items)).toEqual([[0, 1, 2, 3], [4]]);
    expect(cluster(spread, 17.5)).toHaveLength(2);
    expect(cluster(spread, 17.6)).toHaveLength(1);
  });

  it("lets items join a cluster already made, and never joins two of those", () => {
    // Two made clusters side by side, {0, 1} and {2, 3}; 2.4 is nearest the second, 0.4 the first.
    const points = distancesOf([0, 1, 2, 3, 2.4, 0.4, 50, 51]);
    const seeds = [
      [2, 3],
      [0, 1],
    ];
    expect(cluster(points, 5, seeds)).toEqual([
      { items: [0, 1, 5], seed: 1 },
      { items: [2, 3, 4], seed: 0 },
      { items: [6, 7] },
    ]);
  });

  it("keeps every item apart at a cutoff of 0, and takes an empty list", () => {
    expect(groups(0)).toEqual([[0], [1], [2], [3]]);
    expect(cluster([], 1)).toEqual([]);
  });
});
