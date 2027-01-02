// The clock of scheduled tasks (D-101): starts them on time, makes up for a missed run once, and skips one if the last
// is not finished; requests from the admin console and unconfirmed drafts are handled here too.
import type { AccessDesk, ChannelAdapter, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import type { PrivateCards } from './private-cards.ts';
import { DRAFT_MS, planDone, titleOf } from './schedule-cards.ts';
import type { ScheduleMessages } from './schedule-messages.ts';
import type { ScheduleMoves } from './schedule-move.ts';
import { hallCard, type ScheduleNotifier } from './schedule-notify.ts';
import { scheduleBot, scheduleDest } from './schedule-place.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import { jobOf, type Schedule, type ScheduleStore, type Spec } from './schedule-store.ts';
import { latestRun, nextRun, stampIn } from './schedule-time.ts';
import type { Schedules } from './schedules.ts';

const LOOK_MS = 5000;
const HOUR_MS = 3600_000;
/**
 * A late run is only made up within this time: any later, a morning summary is of no use in the evening, and several
 * runs would pile up.
 */
const LATE_MS = 12 * HOUR_MS;
/**
 * Access granted to a task that has not run for this long is withdrawn: access nobody uses should not stay around
 * forever (D-103).
 */
const UNUSED_MS = 90 * 24 * HOUR_MS;

/**
 * How long after an early renewal was rejected it is not asked again. As long as renewals are asked for in advance
 * (policy/jobs.ts), so the next time is after it expired.
 */
const DECLINED_MS = 7 * 24 * HOUR_MS;

export interface ScheduleClockOptions {
  store: ScheduleStore;
  desk: AccessDesk;
  access: Pick<TopicAccess, 'refusal'>;
  channel: ChannelAdapter;
  cards: PrivateCards;
  notifier: ScheduleNotifier;
  schedules: Schedules;
  /** Whether the computer it works on is only not connected at the moment (D-134). */
  away: (s: Schedule) => boolean;
  runs: ScheduleRuns;
  messages: ScheduleMessages;
  moves: ScheduleMoves;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
  everyMs?: number | undefined;
  now?: () => number;
}

export class ScheduleClock {
  readonly #o: ScheduleClockOptions;
  #timer: NodeJS.Timeout | undefined;
  #looking = false;
  #swept = 0;

  constructor(o: ScheduleClockOptions) {
    this.#o = o;
  }

  start() {
    const look = () => {
      if (!this.#looking) this.#o.follow(this.look());
    };
    this.#timer ??= setInterval(look, this.#o.everyMs ?? LOOK_MS).unref();
    look();
  }

  stop() {
    clearInterval(this.#timer);
  }

  async look() {
    this.#looking = true;
    const now = this.#o.now?.() ?? Date.now();
    try {
      for (const w of this.#o.store.wishes()) await this.#try(w.scheduleId, () => this.#o.moves.handle(w));
      for (const s of this.#o.store.all()) await this.#try(s.id, () => this.#one(s, now));
      if (now - this.#swept > HOUR_MS) {
        this.#swept = now;
        for (const s of this.#o.store.all()) await this.#try(s.id, async () => this.#sweep(s, now));
      }
    } finally {
      this.#looking = false;
    }
  }

  /** An error in one does not affect the others. */
  async #try(id: number, work: () => Promise<void>) {
    try {
      await work();
    } catch (e) {
      this.#o.log(tr`The scheduled task ${id} failed: ${(e as Error).stack}`);
    }
  }

  async #one(s: Schedule, now: number) {
    const { store, schedules, messages } = this.#o;
    if (s.draft && now - s.draft.at > DRAFT_MS) schedules.expire(s);
    if (!s.spec) return;
    if (s.runFirst && s.state !== 'asking') {
      // One that is running is dealt with when it ends.
      if (store.current(s.id)) return;
      // A one-time task whose time has passed ends after this run.
      const over = s.state === 'active' && s.nextAt === undefined;
      const fresh = store.set(s.id, { runFirst: undefined, state: over ? 'ended' : s.state });
      return this.#o.away(s) ? this.#notNow(fresh) : this.#start(fresh, now);
    }
    messages.look(s);
    if (s.state === 'active' && s.nextAt !== undefined && s.nextAt <= now) await this.#due(s, s.spec, now);
  }

  async #due(s: Schedule, { when }: Spec, now: number) {
    const { store, runs } = this.#o;
    const at = latestRun(when, s.nextAt as number, now);
    const next = nextRun(when, now);
    const period = next === undefined ? Number.POSITIVE_INFINITY : (nextRun(when, at) ?? next) - at;
    const current = store.current(s.id);
    const late = now - at > Math.min(period / 2, LATE_MS);
    // What is to be skipped is the run at nextAt; if the service was down for a while and it is now a later one's turn,
    // that run is long gone.
    if (s.skip && at === s.nextAt) runs.skip(s, at, 'skipped', tr`skipped on request`);
    else if (late) this.#missed(s, at);
    else if (current) runs.busy(s, at, current);
    // Its computer is asleep or disconnected: looks again until it is back or the run is too late.
    else if (this.#o.away(s)) return;
    else await this.#start(s, at);
    // Records this run before moving on to the next: if the service stops in between, the same run does not happen
    // twice after a restart. If they changed it meanwhile, the change counts.
    if (!this.#same(s)) return;
    store.set(s.id, { nextAt: next, skip: undefined, ...(next === undefined ? { state: 'ended' as const } : {}) });
  }

  #missed(s: Schedule, at: number) {
    const { runs, notifier, store } = this.#o;
    const spec = s.spec as Spec;
    if (spec.computer) {
      // Told once, not for every run while the computer stays off.
      const again = store.runs(s.id, 1)[0]?.state === 'missed';
      runs.skip(s, at, 'missed', tr`the computer or the service was not available in time`);
      if (again && 'cron' in spec.when) return;
      const lines = [
        tr`It was planned for ${stampIn(spec.when.zone, at)}, but the computer "${spec.computer.name}" or the service was not available in time.`,
        'cron' in spec.when
          ? tr`It runs again at the next planned time if the computer is connected.`
          : tr`If you still need it, schedule it again.`,
      ];
      return notifier.tellOwner(s, 'missed', tr`Did not run`, lines, { seq: at });
    }
    runs.skip(s, at, 'missed', tr`the service was not running`);
    // A recurring one runs again and the record is enough; for a one-time task nobody would know unless told.
    if ('cron' in spec.when) return;
    const lines = [
      tr`It was planned for ${stampIn(spec.when.zone, at)}, when the service was not running. If you still need it, schedule it again.`,
    ];
    notifier.tellOwner(s, 'missed', tr`Did not run`, lines, { seq: at });
  }

  /** Asked to run right away, but the computer is not connected: nobody wants it to start at some later moment. */
  #notNow(s: Schedule) {
    const name = s.spec?.computer?.name ?? '';
    const lines = [tr`The computer "${name}" is not connected. Connect it, then ask for the run again.`];
    this.#o.notifier.tellOwner(s, 'missed', tr`Did not run`, lines);
  }

  /**
   * Looks once more after checking the group: if it was paused, deleted or moved to another time meanwhile, it does not
   * start.
   */
  async #start(s: Schedule, at: number) {
    const { main, fallback } = await this.#main(s);
    const now = this.#o.store.get(s.id);
    if (now && this.#same(s)) this.#o.runs.start(now, at, main, fallback);
  }

  /** The same as seen just now; nobody touched it. */
  #same({ id, state, nextAt }: Schedule): boolean {
    const now = this.#o.store.get(id);
    return now?.state === state && now.nextAt === nextAt;
  }

  /**
   * Which main chat to speak in. If the team group cannot be used now, this run goes back to the original chat, marked
   * as such, and the admins are told.
   */
  async #main(s: Schedule): Promise<{ main: ThreadRef; fallback?: boolean }> {
    const { access, desk, cards, follow } = this.#o;
    const dest = scheduleDest(s);
    if (!s.movedTo) return { main: dest };
    const why = await access.refusal(dest, s.owner);
    if (!why) return { main: dest };
    const id = hallCard(s.movedTo);
    const lines = [
      why,
      tr`The results of this run of the scheduled task "${titleOf(s)}" were posted to the original chat.`,
    ];
    if (!cards.askedSince(id, Date.now() - 24 * HOUR_MS))
      follow(
        cards.send(
          planDone(id, tr`The team group cannot be used right now`, lines, 'info'),
          desk.jobs.admins(s.owner.channel).people,
        ),
      );
    const bot = scheduleBot(s);
    // If a moved private task got a new bot and there is no private chat with that bot, nothing can be sent to the old
    // bot's chat; this run is treated as the team group being unavailable.
    if (s.home.private && s.home.bot !== bot && s.dm?.bot !== bot) return { main: dest };
    const back = scheduleDest({ home: s.home, dm: s.dm, runBot: bot ?? null });
    return { main: back, fallback: true };
  }

  /**
   * The requester's own access expires soon: the admins are asked to grant it to the task instead, so it does not
   * suddenly fail on that day.
   */
  #foresee(s: Schedule, spec: Spec, now: number) {
    const { store, schedules } = this.#o;
    if (s.state !== 'active' || s.asked || now - (s.declinedAt ?? 0) < DECLINED_MS) return;
    const asked = schedules.needs(s, spec).flatMap((n) => (n.soon ? [n.ref] : []));
    if (asked.length) schedules.ask(store.set(s.id, { asked }), asked, true);
  }

  /** Once an hour: renews access ahead of time and withdraws what nobody uses. */
  #sweep(s: Schedule, now: number) {
    const { store, desk } = this.#o;
    if (!s.spec) return;
    this.#foresee(s, s.spec, now);
    if (store.current(s.id)) return;
    const used = store.ran(s.id)?.startedAt ?? s.createdAt;
    if (s.state === 'ended' || (s.state !== 'active' && now - used > UNUSED_MS)) desk.jobs.revoke(jobOf(s, s.spec).id);
  }
}
