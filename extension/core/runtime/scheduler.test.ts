import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "./scheduler";
import { CancelledError, LINGER_MS, Scheduler, TURN_MS } from "./scheduler";

/** A job that runs until `finish` is called or its signal aborts, and records each start. */
function controllableJob(name: string, priority: Job<string>["priority"], log: string[]) {
  let finish: () => void = () => {};
  const job: Job<string> = {
    priority,
    run: (signal, attempt) =>
      new Promise<string>((resolve, reject) => {
        log.push(`${name}#${attempt}`);
        finish = () => resolve(name);
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  };
  return { job, finish: () => finish() };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Scheduler", () => {
  it("runs jobs one at a time, in order within a priority", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const a = controllableJob("a", "background", log);
    const b = controllableJob("b", "background", log);
    const ra = scheduler.add(a.job).result;
    const rb = scheduler.add(b.job).result;
    await tick();
    expect(log).toEqual(["a#0"]);
    a.finish();
    expect(await ra).toBe("a");
    await tick();
    expect(log).toEqual(["a#0", "b#0"]);
    b.finish();
    expect(await rb).toBe("b");
  });

  it("puts waiting user work before waiting background work", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const first = controllableJob("first", "user", log);
    const bg = controllableJob("bg", "background", log);
    const user = controllableJob("user", "user", log);
    scheduler.add(first.job);
    scheduler.add(bg.job);
    scheduler.add(user.job);
    await tick();
    first.finish();
    await tick();
    await tick();
    expect(log).toEqual(["first#0", "user#0"]);
  });

  it("stops running background work for user work, then starts it again", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const bg = controllableJob("bg", "background", log);
    const user = controllableJob("user", "user", log);
    const rbg = scheduler.add(bg.job).result;
    await tick();
    const ruser = scheduler.add(user.job).result;
    await tick();
    await tick();
    expect(log).toEqual(["bg#0", "user#0"]);
    user.finish();
    expect(await ruser).toBe("user");
    await tick();
    expect(log).toEqual(["bg#0", "user#0", "bg#1"]);
    bg.finish();
    expect(await rbg).toBe("bg");
  });

  it("doesn't rerun a preempted job that is cancelled before it stops", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const a = controllableJob("a", "background", log);
    const u = controllableJob("u", "user", log);
    const ticket = scheduler.add(a.job);
    await tick();
    const ru = scheduler.add(u.job).result;
    ticket.cancel();
    await expect(ticket.result).rejects.toBeInstanceOf(CancelledError);
    await tick();
    u.finish();
    expect(await ru).toBe("u");
    await tick();
    expect(log).toEqual(["a#0", "u#0"]);
  });

  it("never stops user work", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const first = controllableJob("first", "user", log);
    const second = controllableJob("second", "user", log);
    scheduler.add(first.job);
    await tick();
    scheduler.add(second.job);
    await tick();
    expect(log).toEqual(["first#0"]);
    first.finish();
    await tick();
    await tick();
    expect(log).toEqual(["first#0", "second#0"]);
  });

  it("cancels waiting and running jobs", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const a = controllableJob("a", "user", log);
    const b = controllableJob("b", "user", log);
    const c = controllableJob("c", "user", log);
    const ta = scheduler.add(a.job);
    const tb = scheduler.add(b.job);
    const tc = scheduler.add(c.job);
    await tick();
    tb.cancel();
    await expect(tb.result).rejects.toBeInstanceOf(CancelledError);
    ta.cancel();
    await expect(ta.result).rejects.toBeInstanceOf(CancelledError);
    await tick();
    expect(log).toEqual(["a#0", "c#0"]);
    c.finish();
    expect(await tc.result).toBe("c");
  });

  it("passes on a job's own error", async () => {
    const scheduler = new Scheduler();
    const result = scheduler.add({
      priority: "user",
      run: () => {
        throw new Error("boom");
      },
    }).result;
    await expect(result).rejects.toThrow("boom");
  });

  it("reports when it becomes busy and idle", async () => {
    const changes: boolean[] = [];
    const scheduler = new Scheduler((busy) => changes.push(busy));
    const a = controllableJob("a", "user", []);
    const result = scheduler.add(a.job).result;
    expect(changes).toEqual([true]);
    await tick();
    a.finish();
    await result;
    await tick();
    expect(changes).toEqual([true, false]);
  });
});

describe("Scheduler with two models", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Adds a job on a model that takes `ms`, and records its start. */
  function add(
    scheduler: Scheduler,
    log: string[],
    name: string,
    model: string,
    priority: Job<void>["priority"],
    ms = 100,
  ) {
    return scheduler.add<void>({
      priority,
      model,
      run: (signal) => {
        log.push(name);
        return new Promise((resolve) => {
          setTimeout(resolve, ms);
          signal.addEventListener("abort", () => resolve());
        });
      },
    }).result;
  }

  it("goes on with the model at work, then gives the other its turn", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    void add(scheduler, log, "a1", "a", "user");
    void add(scheduler, log, "b1", "b", "user");
    void add(scheduler, log, "a2", "a", "user", TURN_MS);
    void add(scheduler, log, "a3", "a", "user");
    await vi.advanceTimersByTimeAsync(TURN_MS + 1000);
    expect(log).toEqual(["a1", "a2", "b1", "a3"]);
  });

  it("waits a moment for the next part of a summary before it changes model", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const part = add(scheduler, log, "part 1", "a", "user");
    void add(scheduler, log, "page", "b", "user");
    void part.then(() => setTimeout(() => add(scheduler, log, "part 2", "a", "user"), LINGER_MS / 2));
    await vi.advanceTimersByTimeAsync(100 + LINGER_MS);
    expect(log).toEqual(["part 1", "part 2"]);
    await vi.advanceTimersByTimeAsync(LINGER_MS);
    expect(log).toEqual(["part 1", "part 2", "page"]);
  });

  it("holds background work of the other model back between parts even once the turn is over", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    const part = add(scheduler, log, "part 1", "a", "user", TURN_MS + 1);
    void add(scheduler, log, "page", "b", "background");
    void part.then(() => setTimeout(() => add(scheduler, log, "part 2", "a", "user"), LINGER_MS / 2));
    await vi.advanceTimersByTimeAsync(TURN_MS + LINGER_MS);
    expect(log).toEqual(["part 1", "part 2"]);
  });

  it("changes model at once when the one at work has been idle", async () => {
    const log: string[] = [];
    const scheduler = new Scheduler();
    void add(scheduler, log, "a1", "a", "user");
    await vi.advanceTimersByTimeAsync(100 + LINGER_MS);
    void add(scheduler, log, "b1", "b", "background");
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toEqual(["a1", "b1"]);
  });
});
