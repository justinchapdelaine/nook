// Agglomerative clustering over embeddings: start with every item on its own and keep joining the
// two closest clusters until none are closer than the cutoff. No model and no browser APIs.

function unit(vector: readonly number[]): number[] {
  const length = Math.hypot(...vector);
  return vector.map((x) => x / length);
}

/** Cosine distance between every two vectors: 0 for the same direction, 1 for unrelated ones. */
export function cosineDistances(vectors: readonly (readonly number[])[]): number[][] {
  const units = vectors.map(unit);
  const distances = units.map(() => new Array<number>(units.length).fill(0));
  for (const [i, a] of units.entries()) {
    for (let j = i + 1; j < units.length; j++) {
      const b = units[j] as number[];
      let distance = 1;
      for (let k = 0; k < a.length; k++) distance -= (a[k] as number) * (b[k] as number);
      // Rounding can take it a hair below 0.
      (distances[i] as number[])[j] = (distances[j] as number[])[i] = Math.max(0, distance);
    }
  }
  return distances;
}

/** Items that belong together, as ascending indexes. `seed` is the index of the seed they started from, if any. */
export interface Cluster {
  items: number[];
  seed?: number;
}

/**
 * Clusters items by their pairwise `distances`, joining clusters less than `cutoff` apart, where
 * the distance between two clusters is the mean over every pair of their items. `seeds` are
 * clusters already made, as item indexes: others can join them, but two seeds never join, and
 * nothing joins one with no items. Returns every cluster, in order of its first item, items on
 * their own included.
 */
export function cluster(
  distances: readonly (readonly number[])[],
  cutoff: number,
  seeds: readonly (readonly number[])[] = [],
): Cluster[] {
  const seeded = new Set(seeds.flat());
  const clusters: Cluster[] = [
    ...seeds.map((items, seed) => ({ items: [...items], seed })),
    ...distances.flatMap((_, i) => (seeded.has(i) ? [] : [{ items: [i] }])),
  ];
  // The sum of distances between two clusters' items. When two join, their sums add up, so no
  // pair of items is ever looked at again.
  const sums = clusters.map((a) =>
    clusters.map((b) => a.items.reduce((sum, i) => b.items.reduce((s, j) => s + (distances[i]?.[j] ?? 0), sum), 0)),
  );
  while (true) {
    let closest = { distance: cutoff, i: -1, j: -1 };
    for (const [i, a] of clusters.entries()) {
      for (let j = i + 1; j < clusters.length; j++) {
        const b = clusters[j] as Cluster;
        if (a.items.length === 0 || (a.seed !== undefined && b.seed !== undefined)) continue;
        const distance = (sums[i]?.[j] as number) / (a.items.length * b.items.length);
        if (distance < closest.distance) closest = { distance, i, j };
      }
    }
    const { i, j } = closest;
    if (i < 0) break;
    // Seeds come first in the list, so when one of the two is a seed, it is the first.
    const [kept, joined] = [sums[i] as number[], sums[j] as number[]];
    clusters[i]?.items.push(...(clusters[j] as Cluster).items);
    for (const [k, row] of sums.entries()) row[i] = kept[k] = (kept[k] as number) + (joined[k] as number);
    for (const list of [clusters, sums, ...sums]) list.splice(j, 1);
  }
  return clusters
    .map((each) => ({ ...each, items: each.items.toSorted((a, b) => a - b) }))
    .toSorted((a, b) => (a.items[0] ?? 0) - (b.items[0] ?? 0));
}
