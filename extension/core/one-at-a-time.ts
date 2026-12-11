/**
 * Returns a function that runs async steps one after another, each starting
 * once the one before has settled, whether it succeeded or failed.
 */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(step: () => Promise<T>): Promise<T> => {
    const next = last.then(step, step);
    last = next.catch(() => {});
    return next;
  };
}
