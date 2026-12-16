// The results block: one JSON document holding the environment and the
// latest run of each experiment. Kept in chrome.storage.local so a long
// session survives a page reload.
import { KEYS } from "./storage-keys";

export const RESULTS_SCHEMA = "nook-bench/1";

export type Results = { schema: string; [section: string]: unknown };

export async function loadResults(): Promise<Results> {
  const stored = (await chrome.storage.local.get(KEYS.results))[KEYS.results] as Results | undefined;
  return stored?.schema === RESULTS_SCHEMA ? stored : { schema: RESULTS_SCHEMA };
}

// Writes run one after another: each reads the whole block and writes it back,
// so two at once would lose one, and a clear could be undone by a write already under way.
let writes: Promise<unknown> = Promise.resolve();
function queued<T>(write: () => Promise<T>): Promise<T> {
  const next = writes.then(write);
  writes = next.catch(() => {});
  return next;
}

/** Sets one section to what `update` makes of its current value. */
export function updateSection<T>(section: string, update: (current: T | undefined) => T): Promise<void> {
  return queued(async () => {
    const results = await loadResults();
    results[section] = update(results[section] as T | undefined);
    await chrome.storage.local.set({ [KEYS.results]: results });
  });
}

export const saveSection = (section: string, value: unknown) => updateSection(section, () => value);

export const clearResults = () => queued(() => chrome.storage.local.remove(KEYS.results));

/** Rounds numbers so the block stays short enough to paste. */
export function formatResults(results: Results): string {
  return JSON.stringify(
    results,
    (_key, value) => (typeof value === "number" && !Number.isInteger(value) ? Math.round(value * 100) / 100 : value),
    1,
  );
}
