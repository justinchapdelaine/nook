// Grouping tabs by similarity (E12), with the code Nook ships (extension/core/tasks/group-tabs.ts and
// cluster.ts), in the bench's terms: a window's tabs in, groups as tab numbers out. Pure, so the unit
// tests run it in Node.
import { cluster } from "../../extension/core/tasks/cluster";
import { tabText } from "../../extension/core/tasks/group-tabs";
import type { WindowTab } from "./fixtures";
import type { Partition } from "./grouping-quality";
import { prepareTabs } from "./grouping-quality";

/** The text Nook embeds for each tab. */
export const tabTexts = (tabs: readonly Pick<WindowTab, "title" | "url">[]): string[] =>
  prepareTabs(tabs).items.map(tabText);

/** Groups of two or more tabs, as Nook makes them; a tab close to no other stays out. */
export const similarityGroups = (distances: number[][], cutoff: number): Partition =>
  cluster(distances, cutoff).flatMap(({ items }) => (items.length >= 2 ? [items] : []));
