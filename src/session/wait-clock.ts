// Regularly looks at what is being waited for and followed (D-70, D-110), and wakes the original task on a result or
// change. Looking does not use the model.
// The turn that wakes up keeps the original requester and card; access is as of that moment (INV-14).
import type { ChangeState, ChangeWatcher, Feedback, ResourceRef, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Replies } from './replies.ts';
import type { SessionStore } from './store.ts';
import { WAKE } from './turn-kinds.ts';
import type { WaitCards } from './wait-cards.ts';
import { type Event, lateOf, lookOf, newsOf, resultOf, type Seen, seenOf, wakePrompt } from './wait-events.ts';
import type { PendingWait, WaitKind, WaitStore } from './wait-store.ts';

/** How many times it may continue by itself since a person last spoke. */
export const MAX_WAKES = 20;
export const TIRED = tr`It continued automatically ${MAX_WAKES} times in a row; waiting for the requester to confirm`;
export const MINUTE = 60_000;
/**
 * After a recent change it looks every minute; later at a tenth of the time it has been quiet, so finding out late is
 * only a tenth late. At most this many times the interval, which is 15 minutes.
 */
const SLOWEST = 15;
/** Stops following after this long without changes; the same as the longest single wait. */
export const IDLE_DAYS = 7;
const IDLE_MS = IDLE_DAYS * 24 * 60 * MINUTE;

export interface WaitClockOptions {
  waits: WaitStore;
  cards: WaitCards;
  store: SessionStore;
  replies: Replies;
  watcher: ChangeWatcher;
  canRead: (thread: ThreadRef, ref: ResourceRef) => boolean;
  /** A turn is running in the thread. */
  busy: (threadKey: string) => boolean;
  kick: (threadKey: string) => void;
  log: (msg: string) => void;
  /** Looks at a background task (background.ts). */
  job: (w: PendingWait) => Promise<Found | undefined>;
  /** The shortest interval between looks. */
  everyMs: number;
}

/** Something that wakes the task. kind: what it goes on waiting for afterwards; missing if nothing. */
export interface Found {
  id: number;
  events: Event[];
  kind?: WaitKind | undefined;
  seen?: Seen | undefined;
}

export class WaitClock {
  readonly #o: WaitClockOptions;
  /**
   * What it looked like last time. Checks are registered one after another, so only the same result twice in a row
   * counts.
   */
  readonly #last = new Map<number, string>();
  /** How many looks in a row failed, and the latest reason. */
  readonly #trouble = new Map<number, { times: number; said: string }>();
  /** When to look next. After a restart everything is looked at once first. */
  readonly #due = new Map<number, number>();
  #looking: Promise<void> | undefined;

  constructor(o: WaitClockOptions) {
    this.#o = o;
  }

  /** Looks at each one that is due. Does not start again while the last round is still going. */
  look(): Promise<void> {
    this.#looking ??= this.#lookAll().finally(() => {
      this.#looking = undefined;
    });
    return this.#looking;
  }

  /** There was activity in the thread, so these start counting from the beginning. */
  nudge(threadKey: string) {
    for (const w of this.#o.waits.waiting(threadKey)) {
      this.#o.waits.save({ ...w, movedAt: Date.now() });
      this.#due.delete(w.id);
    }
  }

  async #lookAll() {
    const { waits, cards, log } = this.#o;
    const found = new Map<number, Found[]>();
    const all = waits.waiting();
    for (const memo of [this.#last, this.#trouble, this.#due])
      for (const id of memo.keys()) if (!all.some((w) => w.id === id)) memo.delete(id);
    for (const w of all) {
      try {
        const f = w.job ? await this.#o.job(w) : w.change ? await this.#see(w, w.change) : this.#time(w);
        const replyId = cards.replyOf(w);
        if (f && replyId !== undefined) found.set(replyId, [...(found.get(replyId) ?? []), f]);
      } catch (e) {
        log(tr`Cannot look at wait ${w.id}: ${(e as Error).message}`);
      }
    }
    // Several things that happen at about the same time wake it only once.
    for (const [replyId, list] of found) this.#wake(replyId, list);
  }

  #time = ({ id, until, next }: PendingWait): Found | undefined =>
    Date.now() >= until ? { id, events: [{ said: 'The time it was waiting for has come', next }] } : undefined;

  /**
   * If it is only followed and the task is running, waiting for someone or was stopped, it is not disturbed; it is
   * looked at afterwards, so no change is missed.
   * If it waits for an answer or a click on "Continue" and someone has spoken in the thread since, it need not wait:
   * that card may never be clicked.
   */
  #held({ threadKey, turnId }: PendingWait): boolean {
    const { busy, waits, store, replies } = this.#o;
    const replyId = store.turn(turnId)?.replyId ?? turnId;
    const v = replies.view(replyId);
    if (busy(threadKey) || v.phase !== 'ended' || v.waits.length || waits.halted(threadKey)) return true;
    return !!(v.asking || v.paused) && !waits.spokenSince(threadKey, replyId);
  }

  async #see(before: PendingWait, change: NonNullable<PendingWait['change']>): Promise<Found | undefined> {
    const { waits, cards, store, watcher, canRead } = this.#o;
    const { id } = before;
    const thread = store.turn(before.turnId)?.thread;
    if (!thread || !canRead(thread, change.ref)) {
      const what = before.kind === 'follow' ? tr`following` : tr`waiting`;
      cards.end(
        before,
        'dropped',
        tr`This group can no longer read the repository of PR #${change.number}; stopped ${what}.`,
      );
      return undefined;
    }
    const late = before.kind !== 'follow' && Date.now() >= before.until;
    if (!late && Date.now() < (this.#due.get(id) ?? 0)) return undefined;
    if (before.kind === 'follow' && this.#held(before)) return this.#rest(before);
    const state = await watcher.look(change).catch((e: Error) => this.#failed(id, e.message));
    if (state) this.#trouble.delete(id);
    // While looking, someone may have canceled it, or it may be waiting for something else now.
    const w = waits.live(id);
    if (!w || w.kind !== before.kind) return undefined;
    if (!state) {
      this.#plan(w, false);
      if (late) return this.#done(w, lateOf(w, undefined, this.#trouble.get(id)?.said));
      return this.#rest(w);
    }
    return this.#judge(w, state, late);
  }

  #failed(id: number, said: string): undefined {
    this.#trouble.set(id, { times: (this.#trouble.get(id)?.times ?? 0) + 1, said });
  }

  #judge(w: PendingWait, state: ChangeState, late: boolean): Found | undefined {
    const change = w.change as NonNullable<PendingWait['change']>;
    const seen = w.seen ?? seenOf(state);
    const look = lookOf(state, seen);
    const last = this.#last.get(w.id);
    const steady = last === look;
    this.#last.set(w.id, look);
    if (last !== undefined && !steady) w.movedAt = Date.now();
    this.#plan(w, !steady);

    // The team shares one account: what this account writes while the task is running counts as its own reply; what it
    // writes at other times comes from people or other tasks.
    const own = (f: Feedback) => f.byAuthor && this.#o.waits.ranAt(w.threadKey, f.at);
    const known = new Set(seen.feedback);
    const reviewed = state.feedback.some((f) => f.kind === 'review' && !known.has(f.id) && !own(f));
    const open = state.state === 'open';
    const result = resultOf(w.kind, change, state, reviewed);
    if (w.kind === 'follow' && !open) {
      this.#o.cards.end(w, 'done', tr`${result}. Following has ended.`);
      return undefined;
    }
    const news = w.follow && open && !this.#held(w) ? newsOf(state, seen, steady, own) : undefined;
    const sure = result && (late || w.kind === 'review' || !open || steady);
    if (sure || late) return this.#done(w, sure ? result : lateOf(w, state, undefined), open, news?.seen ?? seen);
    if (news?.said.length) {
      const event = { said: `PR #${change.number} ${news.said.join(tr`, `)}`, url: change.url };
      return { id: w.id, events: [event], kind: w.kind, seen: news.seen };
    }
    this.#o.waits.save({ ...w, seen: news?.seen ?? seen });
    return this.#rest(w);
  }

  /** What it was waiting for has a result, or never will. If it is still followed, following goes on. */
  #done(w: PendingWait, said: string, open = true, seen = w.seen): Found {
    const events = [{ said, url: w.change?.url, next: w.next }];
    return { id: w.id, events, ...(w.follow && open ? { kind: 'follow' as const, seen } : {}) };
  }

  /** Quiet for too long; no longer followed. */
  #rest(w: PendingWait): undefined {
    if (w.kind !== 'follow' || Date.now() - w.movedAt < IDLE_MS) return;
    const why = this.#trouble.get(w.id);
    const said = why
      ? tr`could not be looked up or did not change for ${IDLE_DAYS} days (${why.said})`
      : tr`did not change for ${IDLE_DAYS} days`;
    this.#o.cards.end(w, 'idle', tr`PR #${w.change?.number} ${said}, so it is no longer followed.`);
  }

  #plan({ id, movedAt, kind, until }: PendingWait, soon: boolean) {
    const { everyMs } = this.#o;
    const quiet = this.#trouble.has(id)
      ? everyMs * 2 ** ((this.#trouble.get(id)?.times ?? 1) - 1)
      : (Date.now() - movedAt) / 10;
    const gap = soon ? everyMs : Math.min(everyMs * SLOWEST, Math.max(everyMs, quiet));
    // The timer runs at the same interval, so half a beat early counts as due; otherwise it would miss a beat every
    // time.
    const at = Date.now() + gap - everyMs / 2;
    this.#due.set(id, kind === 'follow' ? at : Math.min(at, until));
  }

  #wake(replyId: number, found: Found[]) {
    const { store, waits, cards, replies, busy, kick } = this.#o;
    const first = store.turn(replyId);
    if (!first) return;
    // Registered waits were counted then; followed ones never were, so they count here. They stay unrecorded and are
    // told after the requester clicks "Continue".
    const asked = found.some((f) => f.events.some((e) => e.next !== undefined));
    if (!asked && store.countSinceHuman(first.threadKey, WAKE) >= MAX_WAKES)
      return replies.update(replyId, { paused: TIRED });
    const events = waits.atomic(() => {
      const live = found.filter((f) => this.#settle(f)).flatMap((f) => f.events);
      if (live.length) store.follow(first, `${WAKE}${found[0]?.id}:${Date.now()}`, wakePrompt(live, first.prompt));
      return live;
    });
    if (!events.length) return;
    // If this request still has a turn running, that one takes care of the updates.
    const resting = replies.view(replyId).phase !== 'working';
    if (resting) replies.proceed(replyId, tr`${events[0]?.said}; continuing`);
    replies.update(replyId, (v) => {
      Object.assign(v, cards.lists(replyId));
      v.steps.push(...events.map((e) => ({ text: e.said, state: 'done' as const })));
      if (resting && busy(first.threadKey)) v.phase = 'queued';
    });
    kick(first.threadKey);
  }

  /** Records that this was told. Returns false if it was canceled meanwhile. */
  #settle({ id, events, kind, seen }: Found): boolean {
    const { waits } = this.#o;
    const w = waits.live(id);
    if (!w) return false;
    if (!kind) return waits.end(id, 'woken', events[0]?.said ?? '');
    waits.save({ ...w, kind, seen, movedAt: Date.now() });
    return true;
  }
}
