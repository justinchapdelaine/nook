import { expect, test } from "vitest";
import { MAX_ITEMS } from "../../core/tasks/group-tabs";
import type { GroupCandidate } from "./group-by-site";
import { colorFor, NO_GROUP } from "./group-by-site";
import { planTopicGroups, prepareTopics, worthAsking } from "./group-by-topic";

const siteOf = (host: string) => host.split(".").slice(-2).join(".");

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

test("every ungrouped tab is an item with its title and address, and named groups are listed", () => {
  const prepared = prepareTopics([...window, tab(9, "file:///home/me/notes.txt", "notes.txt")], groups, siteOf);
  expect(prepared.items).toEqual([
    { title: "Lentil soup", address: "bbcgoodfood.com/soup", tabId: 1 },
    { title: "PR #1", address: "github.com/a", tabId: 2 },
    { title: "Gist", address: "gist.github.com/b", tabId: 3 },
    { title: "Lisbon in 3 days", address: "lonelyplanet.com/lisbon", tabId: 4 },
    { title: "Today", address: "example.com/today", tabId: 8 },
    { title: "notes.txt", address: "Files", tabId: 9 },
  ]);
  expect(prepared.existing).toEqual(["example.com", "Travel"]);
  expect(worthAsking(prepared)).toBe(true);
});

test("the model is asked only when it has something to sort or add to a group", () => {
  expect(worthAsking(prepareTopics([], [], siteOf))).toBe(false);
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/", "A")], [], siteOf))).toBe(false);
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/", "A")], [{ id: 2, title: "Work" }], siteOf))).toBe(true);
  expect(worthAsking(prepareTopics([tab(1, "https://a.com/x", "A"), tab(2, "https://a.com/y", "B")], [], siteOf))).toBe(
    true,
  );
});

test("past what one request holds, tabs are left out", () => {
  const many = Array.from({ length: MAX_ITEMS + 2 }, (_, i) => tab(i + 1, `https://site${i}.com/`, `Tab ${i}`));
  expect(prepareTopics(many, [], siteOf).items).toHaveLength(MAX_ITEMS);
});

test("the model's groups become new groups, additions to existing ones, or nothing for a lone tab", () => {
  const prepared = prepareTopics(window, groups, siteOf);
  const plan = planTopicGroups(
    prepared,
    [
      { name: "Code", items: [1, 2] },
      { name: "travel", items: [3] },
      { name: "Cooking", items: [0] },
    ],
    groups,
  );
  expect(plan).toEqual([
    { title: "Code", color: colorFor("Code"), tabIds: [2, 3] },
    { title: "Travel", color: colorFor("travel"), tabIds: [4], groupId: 10 },
  ]);
});

test("groups with the same name merge, and a tab the model left out stays", () => {
  const prepared = prepareTopics(window, groups, siteOf);
  const plan = planTopicGroups(
    prepared,
    [
      { name: "Weekend", items: [0] },
      { name: "weekend", items: [3] },
    ],
    groups,
  );
  expect(plan).toEqual([{ title: "Weekend", color: colorFor("Weekend"), tabIds: [1, 4] }]);
});
