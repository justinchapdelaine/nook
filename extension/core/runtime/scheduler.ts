// One GPU queue. WebLLM runs one request at a time and can't reorder a
// running one, so the scheduler orders what is waiting: "user" work (what
// the user is waiting on) before "background" work, then first come, first
// served. When user work arrives while background work runs, the
// running job is stopped and put back at the front of its queue, to start
// again from the beginning once the user work is done.
//
// Two language models share the GPU, and changing between them takes about
// 2 s. A summary sends its parts one at a time, so with a page translating
// at the same time every part would cost two changes. So the model at work
// keeps its turn for a while, and a job for the other one waits a moment for
// the next part to arrive.
import type { Priority } from "./protocol";

/** How long one model goes on while work of the same priority waits for another. */
export const TURN_MS = 15_000;
/** How long the GPU waits for more work for the model at work before another is loaded: time for a client to read a reply and send its next request. */
export const LINGER_MS = 300;

export interface Job<T> {
  /** Background jobs must be safe to stop part-way and run again from the start. */
  priority: Priority;
  /** The language model the job runs on, when it runs on one. */
  model?: string;
  /**
   * Does the work. `signal` aborts when the job is cancelled or preempted; the
   * job should stop soon after. `attempt` counts from 0 and goes up each time
   * the job starts again after being preempted.
   */
  run(signal: AbortSignal, attempt: number): Promise<T>;
  /** Called when a long job starts ahead of this one (see tellWaiting). */
  onWait?(): void;
}

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

interface Entry {
  job: Job<unknown>;
  seq: number;
  attempt: number;
  /** Set by cancel(); a job aborted without it was preempted and runs again. */
  cancelled?: boolean;
  controller?: AbortController;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

export interface Ticket<T> {
  result: Promise<T>;
  /** Removes the job from the queue, or stops it if it is running. Its result rejects with CancelledError. */
  cancel(): void;
}

export class Scheduler {
  private waiting: Entry[] = [];
  private running: Entry | undefined;
  private nextSeq = 0;
  private busy = false;
  /** The model of the last job that ran on one, when its turn is over, and when its last job ended. */
  private model: string | undefined;
  private turnEnds = 0;
  private lastEnded = 0;
  private lingering: ReturnType<typeof setTimeout> | undefined;

  /** Called when the scheduler goes from idle to busy and back. */
  constructor(private readonly onBusyChange: (busy: boolean) => void = () => {}) {}

  add<T>(job: Job<T>): Ticket<T> {
    const { promise: result, resolve, reject } = Promise.withResolvers<T>();
    const entry: Entry = { job, seq: this.nextSeq++, attempt: 0, resolve: resolve as (value: unknown) => void, reject };
    this.insert(entry);
    const running = this.running;
    if (running && job.priority === "user" && running.job.priority === "background") {
      running.controller?.abort();
    }
    this.pump();
    return { result, cancel: () => this.cancel(entry) };
  }

  /** For a job that will keep the others waiting long, as it starts: tells them so. */
  tellWaiting(): void {
    for (const { job } of this.waiting) job.onWait?.();
  }

  private insert(entry: Entry): void {
    const rank = (e: Entry) => (e.job.priority === "user" ? 0 : 1);
    const at = this.waiting.findIndex((e) => rank(e) > rank(entry) || (rank(e) === rank(entry) && e.seq > entry.seq));
    if (at < 0) this.waiting.push(entry);
    else this.waiting.splice(at, 0, entry);
  }

  private cancel(entry: Entry): void {
    if (this.running === entry) {
      entry.cancelled = true;
      entry.controller?.abort();
      return;
    }
    const at = this.waiting.indexOf(entry);
    if (at < 0) return;
    this.waiting.splice(at, 1);
    entry.reject(new CancelledError());
    this.updateBusy();
  }

  /** The waiting job to run now: the first one, unless it needs another model while the one at work has its turn. */
  private next(): Entry | undefined {
    const [first] = this.waiting;
    if (!first?.job.model || !this.model || first.job.model === this.model) return first;
    const now = performance.now();
    const turn = now < this.turnEnds;
    const { priority } = first.job;
    const same = this.waiting.find(({ job }) => job.priority === priority && job.model === this.model);
    if (turn && same) return same;
    // Background work always waits that moment: user work that arrives during its load would stop it, and the load be for nothing.
    const linger = this.lastEnded + LINGER_MS - now;
    if (linger <= 0 || !(turn || priority === "background")) return first;
    this.lingering ??= setTimeout(() => {
      this.lingering = undefined;
      this.pump();
    }, linger);
    return undefined;
  }

  private pump(): void {
    this.updateBusy();
    if (this.running) return;
    const entry = this.next();
    if (!entry) return;
    this.waiting.splice(this.waiting.indexOf(entry), 1);
    this.running = entry;
    const { model } = entry.job;
    if (model && model !== this.model) {
      this.model = model;
      this.turnEnds = performance.now() + TURN_MS;
    }
    const controller = new AbortController();
    entry.controller = controller;
    const settle = (outcome: () => void) => {
      this.running = undefined;
      if (model) this.lastEnded = performance.now();
      if (entry.cancelled) {
        entry.reject(new CancelledError());
      } else if (controller.signal.aborted) {
        entry.attempt++;
        this.insert(entry);
      } else {
        outcome();
      }
      this.pump();
    };
    // Run on a later microtask, so a job that throws at once still settles through `settle`.
    Promise.resolve()
      .then(() => entry.job.run(controller.signal, entry.attempt))
      .then(
        (value) => settle(() => entry.resolve(value)),
        (error: unknown) => settle(() => entry.reject(error)),
      );
  }

  private updateBusy(): void {
    const busy = this.running !== undefined || this.waiting.length > 0;
    if (busy === this.busy) return;
    this.busy = busy;
    this.onBusyChange(busy);
  }
}
