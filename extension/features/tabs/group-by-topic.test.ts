import { expect, test } from "vitest";
import type { GroupCandidate } from "./group-by-site";
import { colorFor, NO_GROUP } from "./group-by-site";
import { planTopicGroups, prepareTopics, worthAsking } from "./group-by-topic";

const tab = (id: number, url: string, title: string, extra: Partial<GroupCandidate> = {}): GroupCandidate => ({
  id,
  url,
  title,
  pinned: false,
  groupId: NO_GROUP,
  ...extra,
});

const window = [
  tab(1, "https://www.bbcgoodfood.com/soup", "Lentil soup"),
  tab(2, "https://github.com/a", "PR #1"),
  tab(3, "https://gist.github.com/b", "Gist"),
  tab(4, "https://www.lonelyplanet.com/lisbon", "Lisbon in 3 days"),
  tab(5, "https://news.example.com/", "News", { groupId: 9 }),
  tab(6, "https://pinned.example/", "Mail", { pinned: true }),
  tab(7, "chrome://settings/", "Settings"),
  tab(8, "https://example.com/today", "Today"),
];
const groups = [{ id: 9, title: "example.com" }, { id: 10, title: "Travel" }, { id: 11 }];

test("every ungrouped tab is an item with its title and address, and groups list their tabs the same way", () => {
  const prepared = prepareTopics([...window, tab(9, "file:///home/me/notes.txt", "notes.txt")], groups);
  expect(prepared.items).toEqual([
    { title: "Lentil soup", address: "bbcgoodfood.com/soup", tabId: 1 },
    { title: "PR #1", address: "github.com/a", tabId: 2 },
    { title: "Gist", address: "gist.github.com/b", tabId: 3 },
    { title: "Lisbon in 3 days", address: "lonelyplanet.com/lisbon", tabId: 4 },
    { title: "Today", address: "example.com/today", tabId: 8 },
    { title: "notes.txt", address: "file", tabId: 9 },
  ]);
  // Travel and the unnamed group have no tabs here to compare with, but a new group can still turn out to be Travel.
  expect(prepared.existing).toEqual([
    { groupId: 9, title: "example.com", tabs: [{ title: "News", address: "news.example.com" }] },
    { groupId: 10, title: "Travel", tabs: [] },
    { groupId: 11, title: "", tabs: [] },
  ]);
  expect(worthAsking(prepared)).toBe(true);
});

test("the model is asked only when it has something to sort or add to a group", () => {
  expect(worthAsking(prepareTopics([], []))).toBe(false);
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/", "A")], []))).toBe(false);
  const work = [{ id: 2, title: "Work" }];
  const inWork = tab(2, "https://b.com/", "B", { groupId: 2 });
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/", "A"), inWork], work))).toBe(true);
  expect(worthAsking(prepareTopics([inWork], work))).toBe(false);
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/", "A")], work))).toBe(false);
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/x", "A"), tab(2, "https://a.com/y", "B")], []))).toBe(true);
});

test("the models' groups become new groups or additions to existing ones, named or not", () => {
  const inGroups = [
    ...window,
    tab(20, "https://a.com/", "Flights", { groupId: 10 }),
    tab(21, "https://b.com/", "Cat", { groupId: 11 }),
  ];
  const prepared = prepareTopics(inGroups, groups);
  const plan = planTopicGroups(prepared, [
    { name: "Code", items: [1, 2] },
    { existing: 2, items: [0] },
    { existing: 1, items: [3] },
  ]);
  expect(plan).toEqual([
    { title: "Code", color: colorFor("Code"), tabIds: [2, 3], groupId: undefined },
    { title: "", color: colorFor(""), tabIds: [1], groupId: 11 },
    { title: "Travel", color: colorFor("Travel"), tabIds: [4], groupId: 10 },
  ]);
});

test("groups with the same name merge, with an existing group of that name too", () => {
  const prepared = prepareTopics(window, groups);
  expect(
    planTopicGroups(prepared, [
      { name: "Weekend", items: [0, 1] },
      { name: "weekend", items: [3, 4] },
    ]),
  ).toEqual([{ title: "Weekend", color: colorFor("Weekend"), tabIds: [1, 2, 4, 8], groupId: undefined }]);
  expect(
    planTopicGroups(prepared, [
      { existing: 0, items: [4] },
      { name: "Example.com", items: [0, 1] },
    ]),
  ).toEqual([{ title: "example.com", color: colorFor("example.com"), tabIds: [8, 1, 2], groupId: 9 }]);
  // Also one whose tabs can't be compared.
  expect(planTopicGroups(prepared, [{ name: "travel", items: [3, 4] }])).toMatchObject([
    { title: "Travel", tabIds: [4, 8], groupId: 10 },
  ]);
});
