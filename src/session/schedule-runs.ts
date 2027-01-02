// Each run of a scheduled task (D-101): starts a turn, tells it the situation, decides what to write when it is done
// and whether to disturb anyone, and stops after repeated failures.
// A run is an ordinary turn of a task in the same queue; this file only handles what is different.
import type { AccessDesk, ChannelAdapter, JobRef, ThreadRef, TurnModel } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { firstLine } from './headline.ts';
import type { PrivateCards } from './private-cards.ts';
import type { Replies } from './replies.ts';
import { type ReplyView, render } from './reply-view.ts';
import { runThread } from './run-threads.ts';
import { sameOne } from './running.ts';
import { longRunCard, runState, titleOf } from './schedule-cards.ts';
import { runBrief } from './schedule-guide.ts';
import type { ScheduleNotifier } from './schedule-notify.ts';
import { scheduleBot, scheduleDest } from './schedule-place.ts';
import {
  jobOf,
  RUNNING,
  type Run,
  type RunState,
  type Schedule,
  type ScheduleStore,
  type Spec,
} from './schedule-store.ts';
import { stampIn } from './schedule-time.ts';
import { type SessionStore, type Turn, threadKeyOf } from './store.ts';
import { numberOf, SCHEDULE } from './turn-kinds.ts';
import type { Result } from './turn-progress.ts';

/** A turn nobody is watching has no time limit; the admins are reminded each time it has run this long. */
export const RUN_NOTICE_MS = 60 * 60_000;
/**
 * Pauses after this many failures in a row: running again would give the same result and only cost money and disturb
 * people. The requester can resume it with one click.
 */
export const MAX_FAILS = 3;
const MAX_NOTE = 200;
const MAX_LAST = 2000;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const ownerKey = ({ owner }: Schedule) => `${owner.channel}:${owner.id}`;

export interface ScheduleRunsOptions {
  store: ScheduleStore;
  desk: AccessDesk;
  sessions: SessionStore;
  replies: Replies;
  channel: ChannelAdapter;
  cards: PrivateCards;
  notifier: ScheduleNotifier;
  /** The line in the main chat changes along with it. */
  refresh: (run: number) => Promise<void>;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
  noticeMs?: number | undefined;
}

interface Found {
  s: Schedule;
  spec: Spec;
  run: Run;
}

export class ScheduleRuns {
  readonly #o: ScheduleRunsOptions;

  constructor(o: ScheduleRunsOptions) {
    this.#o = o;
  }

  /**
   * Which run this turn belongs to. What the requester says in the thread afterwards does not count: someone is present
   * then, so it is an ordinary turn.
   */
  of({ replyId }: Pick<Turn, 'replyId'>): Found | undefined {
    const run = this.#o.store.runOf(replyId);
    const s = run && this.#o.store.get(run.scheduleId);
    return run && s?.spec ? { s, spec: s.spec, run } : undefined;
  }

  /**
   * When it was moved to and runs in the team group: used to check the original chat and the person who scheduled it
   * (D-101). Not returned if it was not moved or fell back, so an old bot is not used to look at an old chat.
   */
  home(turn: Turn): ThreadRef | undefined {
    const f = this.#alone(turn);
    if (!f?.s.movedTo || f.run.main.space !== f.s.movedTo) return undefined;
    const bot = scheduleBot(f.s);
    if (f.s.home.private) return { space: f.s.home.space, thread: '', private: true, ...(bot ? { bot } : {}) };
    return { space: f.s.home.space, thread: '' };
  }

  /** The turn nobody touched: started on time by itself, or continued by itself. */
  #alone = (turn: Turn): Found | undefined => {
    const first = this.#o.sessions.turn(turn.replyId);
    return first && numberOf(first, SCHEDULE) !== undefined ? this.of(turn) : undefined;
  };

  /** The access granted to this task applies in this turn (D-103). */
  job(turn: Turn): JobRef | undefined {
    const f = this.#alone(turn);
    // For a deleted one the access has been withdrawn, and an approval that comes later cannot be used either.
    if (!f || f.s.state === 'deleted') return undefined;
    return jobOf(f.s, { rev: f.run.rev, title: f.spec.title });
  }

  /** The model an admin chose for it (D-107). If the bot was changed midway, it does not apply to the new one. */
  model(turn: Turn): TurnModel | undefined {
    const f = this.#alone(turn);
    return f && f.run.main.bot === scheduleBot(f.s) ? f.s.model : undefined;
  }

  /** Records one that did not run. */
  skip(s: Schedule, plannedAt: number, state: RunState, note: string) {
    this.#o.store.begin({ scheduleId: s.id, plannedAt, state, main: scheduleDest(s), rev: s.spec?.rev ?? 0, note });
  }

  /**
   * It is time: records this run and queues it. main: which main chat to speak in. A time that already ran does not run
   * again.
   */
  start({ id: scheduleId, owner, spec }: Schedule, plannedAt: number, main: ThreadRef, fallback?: boolean) {
    const { store, sessions, replies, channel, kick } = this.#o;
    if (!spec) return;
    const key = store.atomic(() => {
      const id = store.begin({
        scheduleId,
        plannedAt,
        state: 'running',
        main,
        rev: spec.rev,
        computer: spec.computer?.id,
        ...(fallback ? { fallback } : {}),
      });
      if (id === undefined) return undefined;
      const thread = runThread(main, id);
      const threadKey = threadKeyOf(channel.name, thread);
      const turnId = sessions.enqueue(threadKey, `${SCHEDULE}${id}`, thread, owner, spec.what);
      if (turnId === undefined) throw new Error(tr`Run ${id} is already queued`);
      replies.update(turnId, { quiet: true });
      store.setRun(id, { turnId });
      return threadKey;
    });
    if (key) kick(key);
  }

  /** It is its turn, and the group and the person were checked: one that always speaks opens its thread now. */
  begin(turn: Turn) {
    const f = this.#alone(turn);
    if (f) this.#o.replies.update(turn.replyId, { quiet: f.spec.quiet && !f.run.topic });
  }

  /** What a new conversation has to be told; one that continues already knows. */
  brief(turn: Turn): string | undefined {
    const f = this.#alone(turn);
    if (!f) return undefined;
    const { spec, run, s } = f;
    const { zone } = spec.when;
    const last = this.#o.store.ran(s.id, run.id, ['done', 'failed']);
    const said = last?.turnId === undefined ? undefined : this.#o.replies.concluded(last.turnId) || last.note;
    return runBrief({
      ...{
        title: spec.title,
        quiet: spec.quiet,
        planned: stampIn(zone, run.plannedAt),
        now: stampIn(zone, Date.now()),
      },
      last: last && said ? { at: stampIn(zone, last.plannedAt), said: clip(said, MAX_LAST) } : undefined,
    });
  }

  /** For one that only speaks when there is something new, the word for "nothing to say" must not show. */
  quiet = (turn: Turn): boolean => !!this.#alone(turn)?.spec.quiet;

  /**
   * A turn nobody is watching has no time limit; counted from the start of this run, the admins get a private reminder
   * every full hour.
   * A restart of the service or waiting for something stays the same run and does not start counting again.
   */
  async watch(turn: Turn, run: () => Promise<Result>): Promise<Result> {
    const f = this.#alone(turn);
    if (!f) return run();
    const { noticeMs = RUN_NOTICE_MS } = this.#o;
    const startedAt = f.run.startedAt;
    let told = Math.floor(Math.max(0, Date.now() - startedAt) / noticeMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const nextAt = startedAt + (told + 1) * noticeMs;
      timer = setTimeout(
        () => {
          const now = Math.floor(Math.max(0, Date.now() - startedAt) / noticeMs);
          if (now <= told) return arm();
          told = now;
          this.#longRun(f, told);
          arm();
        },
        Math.max(0, nextAt - Date.now()),
      ).unref();
    };
    arm();
    try {
      return await run();
    } finally {
      clearTimeout(timer);
    }
  }

  #longRun({ s, spec, run }: Found, hours: number) {
    const { desk, cards, store, follow } = this.#o;
    const admins = desk.jobs.admins(s.owner.channel).people;
    // Without any admin, the person who scheduled it is reminded, so that someone knows how long it has been running.
    const people = admins.length ? admins : [ownerKey(s)];
    const latest = (run.turnId !== undefined && store.runOf(run.turnId)) || run;
    follow(cards.send(longRunCard(s, spec, latest, hours), people));
  }

  /**
   * It cannot be used here any more, they are gone, or the bot is gone: not a problem of this run, so it is paused and
   * they get a private message; nothing is said in the chat. Returns whether this is a turn of a scheduled task.
   */
  refused(turn: Turn, why: string): boolean {
    const f = this.#alone(turn);
    if (f) this.pause(f.s, why);
    return !!f;
  }

  pause(s: Schedule, why: string) {
    const { store, notifier } = this.#o;
    if (store.get(s.id)?.state === 'deleted') return;
    const now = store.set(s.id, { state: 'paused', nextAt: undefined, why, auto: true, runFirst: undefined });
    notifier.paused(now, why);
  }

  /**
   * A request started or stopped: if it is a scheduled task, records the result and says what has to be said. The same
   * state may be reported several times.
   */
  changed(replyId: number) {
    const { store, replies, refresh, follow } = this.#o;
    const f = this.of({ replyId });
    if (!f) return;
    const v = replies.view(replyId);
    const state = runState(v, f.spec.quiet);
    const was = f.run.state;
    if (state !== was) {
      const ended = RUNNING.includes(state) ? undefined : Date.now();
      store.setRun(f.run.id, { state, endedAt: ended, note: ended ? noteOf(v) : '' });
    }
    const same = state === 'failed' && this.#sameAsLast(f, noteOf(v));
    // Where this chat may not be used, nothing can be said in it.
    const speak = state === 'done' || state === 'waiting' || state === 'stopped' || (state === 'failed' && !same);
    if (v.quiet && speak && v.phase !== 'refused') replies.update(replyId, { quiet: false });
    if (state !== was) this.#settled(f, state, v, same);
    if (f.run.ref) follow(refresh(f.run.id));
  }

  #sameAsLast({ s, run }: Found, note: string): boolean {
    const last = this.#o.store.ran(s.id, run.id);
    return last?.state === 'failed' && last.note === note;
  }

  /**
   * The state just changed. If repeated failures are about to pause it, only the pause card is sent, without also
   * mentioning them in the thread.
   */
  #settled({ s, run }: Found, state: RunState, v: Readonly<ReplyView>, same: boolean) {
    const { store } = this.#o;
    const refused = v.phase === 'refused';
    const current = store.get(s.id) as Schedule;
    const willPause = state === 'failed' && !refused && current.state === 'active' && current.fails + 1 >= MAX_FAILS;
    if ((state === 'waiting' || (state === 'failed' && !same && !willPause)) && !refused)
      this.#tell(run, s, render(0, v).title);
    if (RUNNING.includes(state)) return;
    if (state !== 'failed') return void store.set(s.id, { fails: 0, toldBusy: undefined });
    if (refused) return;
    const fails = current.fails + 1;
    store.set(s.id, { fails, toldBusy: undefined });
    if (fails >= MAX_FAILS && current.state === 'active')
      this.pause(current, tr`${fails} runs failed in a row. The latest: ${noteOf(v)}`);
  }

  /**
   * If it needs them, one more message notifies them: updating a card does not (D-61). If they are not in the group it
   * runs in, it goes to the private chat (D-101).
   */
  #tell(run: Run, s: Schedule, text: string) {
    const { replies, channel, notifier, follow } = this.#o;
    const say = async () => {
      if (run.turnId !== undefined) await replies.settled(run.turnId);
      if (!run.main.private) {
        const space = await channel.space(run.main.space, run.main.bot).catch(() => undefined);
        const members = space?.members ?? [];
        if (members.length > 0 && !members.some((m) => sameOne(m, s.owner))) {
          await notifier.runAlert(
            s,
            run.id,
            tr`The scheduled task "${titleOf(s)}" needs your attention`,
            [text],
            run.topic,
          );
          return;
        }
      }
      await channel.send(runThread(run.main, run.id), text, [ownerKey(s)]);
    };
    follow(say());
  }

  /** It is time, but the last run has not finished. If that one is waiting for someone, they are reminded once. */
  busy(s: Schedule, plannedAt: number, current: Run) {
    this.skip(s, plannedAt, 'skipped', tr`the previous run has not finished`);
    if (current.state !== 'waiting' || s.toldBusy) return;
    this.#o.store.set(s.id, { toldBusy: true });
    this.#tell(current, s, tr`This run is still waiting for you. Until you handle it, every following run is skipped.`);
  }
}

/** The sentence in the records: the first line of the conclusion, or why it failed. */
function noteOf(v: Readonly<ReplyView>): string {
  if (v.phase === 'refused') return clip(v.facts.join(' '), MAX_NOTE);
  if (v.ending.how === 'failed') return clip(v.ending.said, MAX_NOTE);
  if (v.ending.how === 'stopped') return tr`Stopped by ${v.ending.by}`;
  return clip(v.denied ?? v.lapsed ?? firstLine(v.answer) ?? '', MAX_NOTE);
}
