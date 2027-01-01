// Which of a person's requests the task page is about: in each thread the last one that left them something (D-96).
// The page asks every few seconds and there is no end to the history, so what is settled and no longer listed is
// recognized from the index of the replies, without looking at it one by one.
import type { Identity } from '../contracts/index.ts';
import { smooth } from './acks.ts';
import { kindOf, OVERTAKEN } from './inbox-kinds.ts';
import type { Ask, InboxStore } from './inbox-store.ts';
import type { Replies } from './replies.ts';
import type { ScheduleStore } from './schedule-store.ts';
import type { SessionStore } from './store.ts';

/** How many days settled ones are kept; older ones are in the chat. */
const DONE_MS = 7 * 24 * 3600_000;

export interface Listed extends Ask {
  /** A scheduled task has run again since, so this result needs no attention. */
  passed: boolean;
  /** Once it is settled it is no longer listed. */
  stale: boolean;
}

export interface InboxAsksOptions {
  store: Pick<SessionStore, 'turn' | 'unasked'>;
  marks: InboxStore;
  replies: Pick<Replies, 'view' | 'unsettled'>;
  schedules: Pick<ScheduleStore, 'byTurn'>;
  /** Whether a thread is the run of a scheduled task. */
  isRun: (threadKey: string) => boolean;
}

export class InboxAsks {
  readonly #o: InboxAsksOptions;

  constructor(o: InboxAsksOptions) {
    this.#o = o;
  }

  /** In all threads, newest first. Each is only looked up when it is its turn, so stopping early saves the rest. */
  all = (who: Identity): Generator<Ask> => this.#last(this.#o.marks.asks(who));

  /** The one with this number, if it is the last of its thread. */
  find(who: Identity, replyId: number): Ask | undefined {
    const { store, marks } = this.#o;
    const threadKey = store.turn(replyId)?.threadKey;
    if (!threadKey) return undefined;
    const [last] = this.#last(marks.asks(who, threadKey));
    return last?.replyId === replyId ? last : undefined;
  }

  /** What belongs in the list: everything that is not settled, and what was settled in the last few days. */
  listed(who: Identity): Listed[] {
    const { marks, replies, schedules } = this.#o;
    const all = marks.asks(who);
    const [open, pins, runs] = [replies.unsettled(), marks.pins(`${who.channel}:${who.id}`), schedules.byTurn()];
    const settled = marks.settled();
    const since = Date.now() - DONE_MS;
    const stale = (a: Ask) => a.at <= since && !pins.has(a.threadKey);
    // What stopped before the page was enabled counts as settled, unless it still waits for something.
    const over = (a: Ask) => {
      if (!stale(a) || settled.get(a.replyId) === a.basis) return stale(a);
      return !(marks.old(a.basis) ? open.get(a.replyId) : open.has(a.replyId));
    };
    const threads = new Set(all.filter((a) => !over(a)).map((a) => a.threadKey));
    /** The scheduled tasks with a newer run. */
    const ran = new Set<number | undefined>();
    const worth = (a: Ask) => {
      const schedule = runs.get(a.replyId);
      return threads.has(a.threadKey) || (schedule !== undefined && !ran.has(schedule));
    };
    const out: Listed[] = [];
    for (const a of this.#last(all, worth)) {
      const schedule = runs.get(a.replyId);
      const passed = schedule !== undefined && ran.has(schedule);
      ran.add(schedule);
      const gone = passed && stale(a) && OVERTAKEN.has(kindOf(replies.view(a.replyId), undefined));
      if (!gone && !over(a)) out.push({ ...a, passed, stale: stale(a) });
    }
    return out;
  }

  /**
   * The last thing they asked for in each thread. Turns that only handled messages from other tasks have nothing for
   * them to read and do not count.
   */
  *#last(asks: Ask[], worth: (a: Ask) => boolean = () => true): Generator<Ask> {
    const { store, replies, isRun } = this.#o;
    const seen = new Set<string>();
    for (const a of asks) {
      if (seen.has(a.threadKey) || !worth(a)) continue;
      const v = replies.view(a.replyId);
      // A scheduled task with nothing to say yet (nothing new, or still running) is found under "Scheduled tasks"; one
      // with a result is listed.
      if (isRun(a.threadKey) ? v.quiet : v.phase === 'ended' && smooth(v) && store.unasked(a.replyId)) continue;
      seen.add(a.threadKey);
      yield a;
    }
  }
}
