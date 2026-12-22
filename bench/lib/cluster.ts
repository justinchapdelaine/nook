// Agglomerative clustering over embeddings (E12): start with every item on its own and keep joining
// the two closest clusters until none are closer than the cutoff. No model and no browser APIs.

/** How the distance between two clusters is taken from their items': the mean of all pairs, or the farthest pair. */
export type Linkage = "average" | "complete";

function unit(vector: readonly number[]): number[] {
  const length = Math.hypot(...vector);
  return vector.map((x) => x / length);
}

/** Cosine distance between every two vectors: 0 for the same direction, 1 for unrelated ones. */
export function cosineDistances(vectors: readonly (readonly number[])[]): number[][] {
  const units = vectors.map(unit);
  return units.map((a) =>
    units.map((b) =>
      Math.max(
        0,
        a.reduce((sum, x, k) => sum - x * (b[k] as number), 1),
      ),
    ),
  );
}

/**
 * Clusters items by their pairwise `distances`, joining clusters less than `cutoff` apart. Returns
 * every cluster as ascending item indexes, in order of its first item, items on their own included.
 */
export function cluster(distances: readonly (readonly number[])[], linkage: Linkage, cutoff: number): number[][] {
  const clusters = distances.map((_, i) => [i]);
  const between = (a: number[], b: number[]) => {
    const all = a.flatMap((i) => b.map((j) => distances[i]?.[j] as number));
    return linkage === "complete" ? Math.max(...all) : all.reduce((sum, d) => sum + d, 0) / all.length;
  };
  while (true) {
    let closest = { distance: cutoff, i: -1, j: -1 };
    for (const [i, a] of clusters.entries()) {
      for (let j = i + 1; j < clusters.length; j++) {
        const distance = between(a, clusters[j] as number[]);
        if (distance < closest.distance) closest = { distance, i, j };
      }
    }
    if (closest.i < 0) break;
    const [joined] = clusters.splice(closest.j, 1);
    clusters[closest.i]?.push(...(joined as number[]));
  }
  // Still in order of their first items: a cluster always joins one that starts earlier.
  return clusters.map((items) => items.toSorted((a, b) => a - b));
}
