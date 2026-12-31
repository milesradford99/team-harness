// What goes on after a task ends (D-70, D-110): with a tool the agent registers waiting for checks, a review or a time,
// or following a pull request;
// the service itself registers those it pushed and wrote in the answer, without relying on it to remember. The turn
// ends after registering; how they are looked at and wake the task is in wait-clock.ts.

import type { ChangeHead, ChangeRef, Identity, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { Background, type BackgroundOptions } from './background.ts';
import { changesIn } from './headline.ts';
import { sameOne } from './running.ts';
import type { Turn } from './store.ts';
import { WAKE } from './turn-kinds.ts';
import { awaited, WaitCards } from './wait-cards.ts';
import { IDLE_DAYS, MAX_WAKES, MINUTE, TIRED, WaitClock, type WaitClockOptions } from './wait-clock.ts';
import { resultOf, type Seen, seenOf, titleOf } from './wait-events.ts';
import type { PendingWait, WaitKind } from './wait-store.ts';

/**
 * How many things a thread can wait for at a time. Followed ones do not count: their number depends on how many pull
 * requests it pushed.
 */
const MAX_WAITS = 3;
const MAX_MINUTES = IDLE_DAYS * 24 * 60;
/** If the platform cannot find one when the turn ends, each look tries again, this many times. */
const MAX_TRIES = 60;

export interface WaitsOptions
  extends Omit<WaitClockOptions, 'cards' | 'everyMs' | 'job'>,
    Pick<BackgroundOptions, 'background' | 'bots'> {
  /** The shortest interval between looks. */
  everyMs?: number | undefined;
  /** Whether this commit of a pull request was pushed from this session's working directory. */
  pushed: (sessionKey: string, head: ChangeHead) => boolean;
  /** Which task holds it, for the turn that wants to register it: one from another chat is not named. */
  nameOf: (threadKey: string, asker: Turn) => string | undefined;
  follow: (p: Promise<unknown>) => void;
}

type Input = Record<string, string | number | undefined>;

export class Waits {
  readonly #o: WaitsOptions;
  readonly #cards: WaitCards;
  readonly #clock: WaitClock;
  /** Background tasks (D-102): they share registration, waking up and cards. */
  readonly jobs: Background;
  /** How often one that should be followed could not be found on the platform. */
  readonly #later = new Map<string, { turn: Turn; tries: number }>();
  #timer: NodeJS.Timeout | undefined;

  constructor(o: WaitsOptions) {
    this.#o = o;
    this.#cards = new WaitCards(o);
    const cards = this.#cards;
    this.jobs = new Background({ ...o, cards });
    this.#clock = new WaitClock({ ...o, cards, job: (w) => this.jobs.look(w), everyMs: o.everyMs ?? MINUTE });
  }

  start() {
    const look = () => {
      this.jobs.catchUp();
      this.#o.follow(this.#clock.look());
      for (const [url, { turn }] of this.#later) this.#o.follow(this.#adopt(turn, url));
    };
    this.jobs.start();
    this.#timer ??= setInterval(look, this.#o.everyMs ?? MINUTE).unref();
    look();
  }

  stop() {
    clearInterval(this.#timer);
  }

  /** The tools for this turn. They belong to this turn, whatever the agent says. */
  tool(turn: Turn): TurnTool {
    return { ...WAIT_TOOL, call: (input) => this.#add(turn, input) };
  }

  async #add(turn: Turn, { what = 'time', pr, minutes, next }: Input): Promise<string> {
    const { store, waits, replies } = this.#o;
    const kind = what as WaitKind;
    if (kind !== 'follow' && (!Number(minutes) || !next)) throw new Error('minutes and next are missing.');
    const got: { change?: ChangeRef; seen?: Seen } | string =
      kind === 'time' ? {} : await this.#change(turn, kind, String(pr ?? ''));
    if (typeof got === 'string') return got;
    const held = got.change && this.#own(turn, got.change);
    if (kind === 'follow') {
      if (held?.follow) return `Already following ${titleOf(held)}; there is no need to register it again.`;
      const w = this.#put(turn, held, { kind: held?.kind ?? kind, follow: true, ...got });
      return `Now following ${titleOf({ ...w, kind })}. ${FOLLOWED}`;
    }
    const rest = waits.waiting(turn.threadKey).filter((w) => w.kind !== 'follow' && w.id !== held?.id);
    if (rest.filter((w) => !w.job).length >= MAX_WAITS)
      throw new Error(`A thread can wait for at most ${MAX_WAITS} things at once.`);
    if (store.countSinceHuman(turn.threadKey, WAKE) + rest.length >= MAX_WAKES) {
      replies.update(turn.replyId, { paused: TIRED });
      throw new Error(
        `This task has already continued automatically ${MAX_WAKES} times in a row, so it cannot wait again. Report where things stand and end the round; the requester decides whether to continue.`,
      );
    }
    const until = Date.now() + Math.max(1, Math.min(Number(minutes), MAX_MINUTES)) * MINUTE;
    const w = this.#put(turn, held, { kind, until, next: String(next), ...got });
    return `Registered, waiting for: ${titleOf(w)}. Report where things stand in a sentence or two and end the round instead of waiting.`;
  }

  /**
   * Registers one; if this thread already has the same pull request registered, changes that and moves it to this
   * turn's card.
   */
  #put(turn: Turn, held: PendingWait | undefined, w: Partial<PendingWait> & { kind: WaitKind }): PendingWait {
    const now = Date.now();
    const base = { follow: false, until: now + MAX_MINUTES * MINUTE, next: '', ...held };
    const whole = { ...base, ...w, turnId: turn.id, threadKey: turn.threadKey, movedAt: now };
    if (!held) {
      const added = this.#o.waits.add(whole);
      this.#cards.update(turn.replyId);
      return added;
    }
    const from = this.#cards.replyOf(held);
    this.#o.waits.save({ ...whole, id: held.id });
    if (from !== undefined && from !== turn.replyId) this.#cards.touch(from);
    this.#cards.update(turn.replyId);
    return { ...whole, id: held.id };
  }

  /** The one this thread registered itself; if another thread holds it, says which (INV-23). */
  #own(turn: Turn, change: ChangeRef): PendingWait | undefined {
    const held = this.#o.waits.holding(change);
    if (!held || held.threadKey === turn.threadKey) return held;
    throw new Error(
      `PR #${change.number} is already followed by ${this.#o.nameOf(held.threadKey, turn) ?? 'another task'}, and only one task can follow a pull request. Mention this in your final answer. For this task to take over, the requester first has to unfollow it on the card there.`,
    );
  }

  /**
   * Checks that it can be looked at and records its state now. If there is a result already there is nothing to wait
   * for, so the agent is told directly;
   * only "all passed" is registered anyway: right after pushing only one or two checks may be registered, so it counts
   * after another look a while later.
   */
  async #change(turn: Turn, kind: WaitKind, url: string): Promise<{ change: ChangeRef; seen: Seen } | string> {
    const { watcher, canRead } = this.#o;
    const change = watcher.find(url);
    // One that cannot be read and one that is not connected get the same words, without revealing whether the
    // repository exists.
    if (!change || !canRead(turn.thread, change.ref))
      throw new Error(
        'Only pull requests in GitHub repositories this group can read can be waited for. Give the full URL, or wait for a time instead.',
      );
    this.#own(turn, change);
    const now = await watcher.look(change);
    const result = resultOf(kind, change, now, false);
    const early = now.state === 'open' && now.checks === 'passed';
    return result && !early ? `No need to wait, there is already a result: ${result}.` : { change, seen: seenOf(now) };
  }

  /**
   * A turn has ended: followed ones move to this card; pull requests it pushed and wrote in the answer are followed by
   * this thread from now on.
   */
  settled(turn: Turn) {
    this.#clock.nudge(turn.threadKey);
    const v = this.#o.replies.view(turn.replyId);
    if (!turn.thread.thread || v.phase !== 'ended') return;
    this.#bring(turn);
    if (v.ending.how !== 'ok') return;
    for (const url of changesIn(v.answer)) this.#o.follow(this.#adopt(turn, url));
  }

  /**
   * What earlier requests still follow and the background services still running move to the latest card. Continuing by
   * itself later uses the requester's access, so someone else's words cannot take them along (INV-03).
   */
  #bring(turn: Turn) {
    const { store, waits } = this.#o;
    for (const w of waits.waiting(turn.threadKey)) {
      const from = store.turn(w.turnId);
      if (awaited(w) || !from || from.replyId >= turn.replyId) continue;
      if (sameOne(from.commander, turn.commander)) this.#put(turn, w, { kind: w.kind });
    }
  }

  async #adopt(turn: Turn, url: string) {
    const { watcher, canRead, waits, pushed, nameOf, log } = this.#o;
    const change = watcher.find(url);
    if (!change || !canRead(turn.thread, change.ref)) return;
    const held = waits.holding(change);
    if (held?.threadKey === turn.threadKey && held.follow) return;
    // One that someone canceled is not added again by itself.
    if (waits.declined(turn.threadKey, change)) return;
    const tries = this.#later.get(url)?.tries ?? 0;
    this.#later.delete(url);
    try {
      const now = await watcher.look(change);
      if (now.state !== 'open' || !pushed(turn.sessionKey, now.head)) return;
      const holder = waits.holding(change);
      if (holder && holder.threadKey !== turn.threadKey) {
        const who = nameOf(holder.threadKey, turn) ?? tr`another task`;
        return this.#cards.touch(
          turn.replyId,
          tr`PR #${change.number} is already followed by ${who}, which handles its reviews and check results.`,
        );
      }
      this.#put(turn, holder, { kind: holder?.kind ?? 'follow', follow: true, change, seen: seenOf(now) });
    } catch (e) {
      if (tries < MAX_TRIES) this.#later.set(url, { turn, tries: tries + 1 });
      else log(tr`Cannot follow ${url}: ${(e as Error).message}`);
      if (tries === MAX_TRIES)
        this.#cards.touch(
          turn.replyId,
          tr`PR #${change.number} cannot be looked up, so it is not followed automatically.`,
        );
    }
  }

  /**
   * Anyone who sees the card can cancel; background commands being waited for are stopped as well, and the card says
   * who did it. Followed ones stay. Returns whether anything was being waited for.
   */
  cancel(replyId: number, by: Identity): boolean {
    const mine = this.#cards.of(replyId).filter(awaited);
    for (const w of mine) {
      if (w.follow) this.#o.waits.save({ ...w, kind: 'follow' });
      else if (this.#cards.end(w, 'cancelled', undefined, tr`stopped by ${by.name}`)) this.jobs.kill(w);
    }
    if (!mine.length) return false;
    this.#cards.update(replyId);
    this.#o.replies.update(replyId, (v) => v.facts.push(tr`${by.name} canceled waiting.`));
    return true;
  }

  /**
   * No longer follows them. cancelled: not added again by itself later; stopped: only the task was stopped, and it is
   * registered as usual when the task pushes again.
   */
  unfollow(replyId: number, by: Identity, how: 'cancelled' | 'stopped' = 'cancelled'): boolean {
    const mine = this.#cards.of(replyId).filter((w) => w.follow);
    for (const w of mine) this.#cards.end(w, how, tr`${by.name} stopped following PR #${w.change?.number}.`);
    return mine.length > 0;
  }

  /** On which cards the thread still follows something. */
  followed = (threadKey: string): number[] =>
    this.#o.waits.waiting(threadKey).flatMap((w) => (w.follow ? (this.#cards.replyOf(w) ?? []) : []));

  /**
   * Follows again one that was stopped. Continuing by itself later uses the requester's access, so only they can click
   * it (INV-03). Returns why it failed.
   */
  refollow(replyId: number, by: Identity): string | undefined {
    const { store, waits, replies, nameOf } = this.#o;
    const first = store.turn(replyId);
    const { rested = [] } = replies.view(replyId);
    if (!first || !rested.length) return tr`It is already followed, or the pull request has ended`;
    if (!sameOne(first.commander, by))
      return tr`Only ${first.commander.name} can do this: from then on the task continues automatically with their access`;
    for (const { id } of rested) {
      const old = waits.ended(id)?.wait;
      if (!old?.change) continue;
      const holder = waits.holding(old.change);
      if (holder && holder.threadKey !== old.threadKey)
        return tr`Already followed by ${nameOf(holder.threadKey, first) ?? tr`another task`}`;
      if (!holder) waits.add({ ...old, movedAt: Date.now() });
    }
    this.#cards.touch(replyId, tr`${by.name} resumed following.`, []);
    return undefined;
  }
}

const FOLLOWED =
  'A new round starts automatically when there is a new review, a failed check or a conflict. End this round as usual instead of waiting.';

/** Descriptions and parameters of the tools. */
export const WAIT_TOOL: Omit<TurnTool, 'call'> = {
  name: 'wait',
  description: `Waits for the checks or the review of a pull request, or for a time. Use this whenever you need to wait for a result, instead of sleep or repeated queries: register it and end the round, and a new round with the earlier conversation starts once there is a result. Checks and reviews work only for connected GitHub repositories.
Pull requests that you push from your working directory and whose URL is in your final answer are followed automatically until they are merged or closed: a new review, a failed check or a conflict starts a new round, so they need no registration. Wait for checks only if there is more to do once they pass. Only one task can follow a pull request.`,
  input: {
    what: {
      type: 'string',
      description:
        'What to wait for: checks (all checks have a result), review (a new review) or time (a time has come). The first two also continue when the pull request is merged or closed. follow keeps following one that is not followed automatically, such as one pushed from another directory, or one opened by someone else that you now take care of',
      options: ['checks', 'review', 'time', 'follow'],
    },
    pr: {
      type: 'string',
      description: 'The URL of the pull request, required for everything except time',
      optional: true,
    },
    minutes: {
      type: 'number',
      description: `The longest to wait, in minutes, from 1 to ${MAX_MINUTES}. The task continues then even without a result. Omit it for follow`,
      optional: true,
    },
    next: {
      type: 'string',
      description: 'What to do afterwards, written to your future self. Omit it for follow',
      optional: true,
    },
  },
};
