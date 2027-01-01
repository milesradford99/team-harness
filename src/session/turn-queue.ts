// A queue per thread: one turn at a time within a thread, different threads in parallel. When its turn comes it takes
// the lock, runs, and records the result; the queue itself is the pending rows in the table of turns.

import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import type { Bots } from './bots.ts';
import type { ColdTalk } from './cold-talk.ts';
import { type EndsWith, finish, taken } from './finish.ts';
import { type Front, isFront } from './front.ts';
import type { TopicLocks } from './lock.ts';
import { begin, end } from './reply-view.ts';
import type { Current, Running } from './running.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import type { Turn } from './store.ts';
import type { TaskMail } from './task-mail.ts';
import type { Result } from './turn-progress.ts';
import type { TurnRunner } from './turn-runner.ts';
import type { Waits } from './waits.ts';

export interface TurnQueueOptions extends EndsWith {
  locks: TopicLocks;
  bots: Bots;
  access: TopicAccess;
  cold: ColdTalk;
  running: Running;
  mail: TaskMail;
  waits: Waits;
  front: Front;
  schedules: ScheduleRuns;
  runner: TurnRunner;
  follow: (p: Promise<unknown>) => void;
  remind: (replyId: number) => Promise<void>;
  log: (msg: string) => void;
}

export class TurnQueue {
  readonly #o: TurnQueueOptions;
  /** Threads whose queue this process is working through. */
  readonly #draining = new Map<string, Promise<void>>();
  /** The service is shutting down. */
  #stopping = false;

  constructor(o: TurnQueueOptions) {
    this.#o = o;
  }

  get stopping(): boolean {
    return this.#stopping;
  }

  /** Not finished yet. */
  get pending(): Promise<void>[] {
    return [...this.#draining.values()];
  }

  /** This thread is running. */
  busy = (key: string): boolean => this.#draining.has(key);

  /** No new turns; running ones end with the process and continue at the next start. */
  stop() {
    this.#stopping = true;
  }

  /** This thread has queued commands; starts running them if it is idle. */
  kick(key: string) {
    if (this.#draining.has(key)) return;
    // An error in a turn is recorded as a failure, so #drain itself can only throw if not even the failure can be
    // stored. It is not caught here: the process exits with the reason,
    // and the system service restarts it and continues; retrying on would only block the event loop, and no group would
    // get a response.
    const run = this.#drain(key).then(() => {
      this.#draining.delete(key);
      // One queued in the instant after the queue was checked and before wrapping up (a message from another task) must
      // not be missed.
      if (!this.#stopping && this.#o.store.nextPending(key)) this.kick(key);
    });
    this.#draining.set(key, run);
  }

  async #drain(key: string) {
    for (let turn = this.#o.store.nextPending(key); turn && !this.#stopping; turn = this.#o.store.nextPending(key)) {
      await this.#run(turn);
    }
  }

  async #run(next: Turn) {
    const started = Date.now();
    try {
      await this.#attempt(isFront(next) ? this.#o.front.renewed(next) : next, started);
    } catch (e) {
      if (this.#stopping) return;
      this.#o.log(tr`Turn ${next.id} failed: ${(e as Error).stack}`);
      this.#o.store.setStatus(next.id, 'failed', (e as Error).message);
      this.#o.replies.update(next.replyId, (v) =>
        end(v, { how: 'failed', said: tr`The task failed` }, Date.now() - started),
      );
    }
  }

  async #attempt(turn: Turn, started: number) {
    const { id, replyId, sessionKey } = turn;
    const lock = this.#o.locks.acquire(sessionKey);
    if (!lock.ok) return taken(this.#o.store, this.#o.replies, turn, lock.holder);
    let running: Current | undefined;
    try {
      this.#o.store.setStatus(id, 'running');
      running = this.#o.running.start(turn);
      if (await this.#held(turn)) return;
      if (this.#o.cold.hold(turn)) return;
      if (this.#o.retries.hold(turn)) return;
      const ending = await this.#work(turn, running.stop.signal);
      if (this.#stopping && ending.how === 'failed' && !running.by) return;
      this.#o.running.finish(running);
      finish(
        this.#o,
        turn,
        running.by && !running.answered ? { how: 'stopped', by: running.by.name } : ending,
        Date.now() - started,
      );
    } finally {
      this.#o.locks.release(sessionKey);
      // If the service is shutting down, it continues at the next start together with the additions.
      if (!this.#stopping) {
        if (running) this.#o.running.finish(running);
        this.#o.cold.settled(turn.threadKey);
        this.#o.mail.settled(turn.threadKey);
        this.#o.waits.settled(turn);
      }
      this.#o.access.end(id);
      this.#o.bots.release(id);
    }
    this.#o.follow(this.#o.remind(replyId));
  }

  /**
   * Whether it can start. From here until it is done it uses the same configuration (bots.ts). If the configuration
   * changes while the group is being checked, it is checked again: the rules for access go by the bot's mode,
   * so it must not be checked by the old one and started by the new one. After returning false, nothing else may be
   * awaited before access.begin.
   */
  async #held(turn: Turn): Promise<boolean> {
    const { bots, access } = this.#o;
    do {
      bots.pin(turn);
      if (await access.hold(turn)) return true;
    } while (bots.moved(turn));
    return false;
  }

  async #work(turn: Turn, signal: AbortSignal): Promise<Result> {
    const command = this.#o.access.begin(turn);
    // The previous turn already did what was approved for this one to redo.
    if (command === undefined) return this.#o.replies.view(turn.replyId).ending;
    this.#o.schedules.begin(turn);
    this.#o.replies.update(turn.replyId, (v) => begin(v), true);
    if (isFront(turn)) return this.#o.front.run(turn, signal, this.#o.runner.output(turn));
    return this.#o.schedules.watch(turn, () => this.#o.runner.run(turn, command, signal));
  }
}
