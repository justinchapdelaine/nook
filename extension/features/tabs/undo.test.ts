import { expect, test } from "vitest";
import { NO_GROUP } from "./group-by-site";
import type { ClosedTab } from "./undo";
import { findOwnEntries, indexAfterLeftNeighbour } from "./undo";

const closed = (url: string): ClosedTab => ({ id: 1, url, groupId: NO_GROUP });

test("pairs each closed tab with an entry its own close created, by URL, each entry once", () => {
  const after = [
    { sessionId: "s4", url: "https://a.com/" },
    { sessionId: "s3", url: "https://b.com/" },
    { sessionId: "s2", url: "https://a.com/" },
    { sessionId: "s1", url: "https://a.com/" },
  ];
  const tabs = [closed("https://a.com/"), closed("https://b.com/"), closed("https://a.com/")];
  expect(findOwnEntries(tabs, new Set(["s1"]), after)).toEqual(["s4", "s3", "s2"]);
});

test("never takes an entry that was already in the list before the close", () => {
  const after = [{ sessionId: "s1", url: "https://a.com/" }];
  expect(findOwnEntries([closed("https://a.com/")], new Set(["s1"]), after)).toEqual([undefined]);
});

test("a tab goes back right after the tab that was on its left", () => {
  // Was 1 2 3 4; grouping 2 and 4 made it 1 2 4 3. Undo puts back 2, then 4.
  expect(indexAfterLeftNeighbour([1, 2, 3, 4], 2, [1, 2, 4, 3])).toBe(1);
  expect(indexAfterLeftNeighbour([1, 2, 3, 4], 4, [1, 2, 4, 3])).toBe(3);
});

test("tabs closed or opened since don't shift where a tab goes back", () => {
  // Was 1 2 3 4; 1 closed since, 9 opened after 3, and 4 was closed and reopened at the end.
  expect(indexAfterLeftNeighbour([1, 2, 3, 4], 4, [2, 3, 9, 4])).toBe(2);
  // Its left neighbour closed too: the nearest one still open counts.
  expect(indexAfterLeftNeighbour([1, 2, 3, 4], 4, [1, 9, 4])).toBe(1);
});

test("with none of its left neighbours open, a tab goes first", () => {
  expect(indexAfterLeftNeighbour([1, 2, 3], 3, [5, 3])).toBe(0);
  expect(indexAfterLeftNeighbour([1, 2, 3], 1, [2, 3, 1])).toBe(0);
});
