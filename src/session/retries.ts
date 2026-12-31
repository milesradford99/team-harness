// When a network line or the model service is interrupted for a short time, a failed turn retries by itself after a
// while (D-70); when the plan's quota is used up, it continues once it resets (D-104).
// It keeps the same requester and the same card, without one-time approvals (INV-14).
// Whether it is such a failure and whether it is over is decided by brain; this file only handles the queue, the count
// and the words on the card.
// A turn to retry waits in the queue until its time: it survives a restart, "Stop" still works, and other commands in
// the thread do not wait for it.
// For a bot with backup accounts (D-105), until a used-up account recovers, new turns wait as well instead of asking;
// when an admin clicks, or switching is automatic, they continue at once.
import type { PlanLimit } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { type AccountState, SWITCHED, waitLine } from './account-wait.ts';
import type { Bots } from './bots.ts';
import { shortClock } from './clock.ts';
import type { Replies } from './replies.ts';
import { end } from './reply-view.ts';
import type { SessionStore, Turn } from './store.ts';
import { AGAIN, ASKED, ENDED, numberOf, REDO, SCHEDULE } from './turn-kinds.ts';

/**
 * line: the network line is down; service: the model service does not respond; login: authentication failed, which may
 * be a passing fault of the line or of renewing the login, so it is retried only once.
 */
export type Outage = 'line' | 'service' | 'login';

/** What went wrong with a bot's model requests. */
export interface Outages {
  /**
   * A turn failed: whether to retry by itself; undefined if it is not a short interruption. tries: how many times it
   * has retried in a row.
   */
  kindOf(said: string, tries: number): Outage | undefined;
  /** Whether model requests work now. While it is known they do not, retrying waits without using up an attempt. */
  up(): boolean;
}

const MINUTE = 60_000;
/**
 * How long to wait before each retry. This guards against a task that always fails burning quota: each attempt may do
 * part of the work before failing.
 * The first covers the usual interruption of a minute or two, then they get longer, about 45 minutes in total; after
 * that the requester has to click "Retry".
 * Running out of quota counts together: running out several times in a row means one task keeps using up the whole
 * account, and a person has to decide. It waits the first interval after each reset,
 * because some only tell the minute, and the two clocks may differ a little.
 * With the network line it waits for the line to work again anyway, so it uses the first interval each time and goes on
 * soon after that; only before the last attempt does it wait the full time, in case the line keeps coming and going.
 */
const AFTER_MS = [MINUTE, 3 * MINUTE, 10 * MINUTE, 30 * MINUTE];
/**
 * If it stays down, or the quota resets later than this, it no longer waits; the same limit as continuing after
 * downtime (restart.ts).
 */
const MAX_WAIT_MS = 24 * 60 * MINUTE;
const LOOK_MS = 15_000;

/** How long until the next try; undefined if it has tried enough or the quota resets too late. */
export function waitFor(
  after: number[],
  tries: number,
  kind: Outage | 'plan' | undefined,
  resetsAt?: number,
): number | undefined {
  const wait = after[kind === 'line' && tries < after.length - 1 ? 0 : tries];
  if (wait === undefined || resetsAt === undefined) return wait;
  const left = Math.max(0, resetsAt - Date.now());
  return left > MAX_WAIT_MS ? undefined : left + (after[0] ?? 0);
}

const RESUMED: Record<Outage | 'plan', string> = {
  line: tr`The network line was interrupted; the task continued automatically.`,
  service: tr`The model service was interrupted; the task was retried automatically.`,
  login: tr`Authentication with the model service failed; the task was retried automatically.`,
  plan: tr`The account's quota was used up; the task continued automatically after the reset.`,
};

export interface RetriesOptions {
  store: SessionStore;
  replies: Replies;
  bots: Bots;
  /** The model this turn names itself; missing if it is the bot's own (D-107). */
  model: (turn: Turn) => string | undefined;
  /** A turn is running in the thread. */
  busy: (threadKey: string) => boolean;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
  remind: (replyId: number) => Promise<void>;
  afterMs?: number[] | undefined;
  everyMs?: number | undefined;
}

/**
 * now: retrying by itself, the progress on the card; broke: the line that stays on the card when it retries; said: no
 * more retries, the reason.
 */
type Then = { now: string; broke?: string } | { said: string };

export class Retries {
  readonly #o: RetriesOptions;
  readonly #after: number[];
  /** Requests that still failed after retrying; the admins are told when it next recovers. */
  readonly #gaveUp = new Set<number>();
  #timer: NodeJS.Timeout | undefined;

  constructor(o: RetriesOptions) {
    this.#o = o;
    this.#after = o.afterMs ?? AFTER_MS;
  }

  start() {
    this.#timer ??= setInterval(() => this.#look(), Math.min(this.#o.everyMs ?? LOOK_MS, LOOK_MS)).unref();
    this.#look();
  }

  stop() {
    clearInterval(this.#timer);
  }

  /**
   * This turn failed. If it will retry by itself, returns the progress for the card; otherwise the reason. spent:
   * because the account's quota is used up.
   */
  failed(turn: Turn, said: string, spent?: PlanLimit): Then {
    const { store, bots } = this.#o;
    const tries = this.#tries(turn);
    const desk = spent && bots.accounts(turn);
    if (desk?.holds) return this.#ranOut(turn, tries, desk.state(turn.sessionKey, this.#o.model(turn)), said);
    const resetsAt = spent?.resetsAt;
    const kind = resetsAt === undefined ? bots.outages(turn)?.kindOf(said, tries) : 'plan';
    const wait = waitFor(this.#after, tries, kind, resetsAt);
    const why = resetsAt === undefined ? said : tr`${said}; resets at ${shortClock(resetsAt)}`;
    if (!kind || wait === undefined) {
      if (!tries) return { said: why };
      this.#gaveUp.add(turn.replyId);
      return { said: kind ? tr`Retried ${tries} ${plural(tries, 'time')} automatically without success: ${why}` : why };
    }
    const id = this.#follow(turn);
    if (id === undefined) return { said: why };
    store.delay(id, Date.now() + wait, !!desk);
    if (kind === 'plan') return { now: tr`${why}; continues automatically then`, broke: RESUMED.plan };
    const what = said.replace(/(?:，请(?:稍后重试|联系管理员)|[.;] (?:try again later|ask an admin)).*$/i, '');
    const next =
      kind === 'line'
        ? tr`continues automatically once it is back`
        : kind === 'login'
          ? tr`retries automatically in a while`
          : tr`retries automatically in a while (attempt ${tries + 1})`;
    return { now: tr`${what}; ${next}`, broke: RESUMED[kind] };
  }

  /**
   * Queues another turn. A turn that redoes work after an approval has no command of its own; what it has to do is the
   * original request.
   */
  #follow(turn: Turn): number | undefined {
    const { store } = this.#o;
    const from = turn.messageId.startsWith(REDO) ? (store.turn(turn.replyId) ?? turn) : turn;
    return store.follow(turn, `${AGAIN}${turn.id}`, from.prompt);
  }

  /** A bot with backup accounts ran out of quota: if it can switch, queues another turn at once; otherwise it waits. */
  #ranOut(turn: Turn, tries: number, now: AccountState, said: string): Then {
    const why = now.ready ? said : tr`${now.said}; resets at ${shortClock(now.resetsAt)}`;
    const tired = tries >= this.#after.length;
    if (tired || (!now.ready && tooLate(now))) {
      if (tries) this.#gaveUp.add(turn.replyId);
      return {
        said: tired
          ? tr`The account's quota was used up ${tries + 1} times in a row, so the task was stopped: ${why}`
          : why,
      };
    }
    const id = this.#follow(turn);
    if (id === undefined) return { said };
    if (now.ready) {
      const note = now.spare ? SWITCHED : RESUMED.plan;
      this.#o.replies.update(turn.replyId, (v) => void (v.facts.includes(note) || v.facts.push(note)));
      return { now: tr`Switching accounts and continuing` };
    }
    this.#o.store.delay(id, Date.now() + MAX_WAIT_MS, true);
    return { now: waitLine(now), broke: RESUMED.plan };
  }

  /**
   * It is this turn's turn, but the account is known to be used up: the agent is not started, it goes back to wait, and
   * the card says what for. Returns whether it was put back.
   * A task's notice to the front does not wait; if the front cannot speak, the service sends it directly (front.ts).
   */
  hold(turn: Turn): boolean {
    const { store, bots, replies } = this.#o;
    const desk = bots.accounts(turn);
    const first = store.turn(turn.replyId) ?? turn;
    if (!desk?.holds || [ASKED, ENDED].some((k) => numberOf(first, k) !== undefined)) return false;
    const now = desk.state(turn.sessionKey, this.#o.model(turn));
    if (now.ready) return false;
    if (tooLate(now)) {
      const said = tr`${now.said}; resets at ${shortClock(now.resetsAt)}`;
      store.setStatus(turn.id, 'failed', said);
      replies.update(turn.replyId, (v) => {
        v.quiet = false;
        end(v, { how: 'failed', said }, 0);
      });
      return true;
    }
    store.setStatus(turn.id, 'pending');
    store.delay(turn.id, Date.now() + MAX_WAIT_MS, true);
    // A scheduled task waits silently and decides itself whether to say something (schedule-runs.ts).
    const loud = numberOf(first, SCHEDULE) === undefined && { quiet: false };
    replies.update(turn.replyId, { ...loud, phase: 'working', now: waitLine(now) }, true);
    return true;
  }

  /** The account was switched or recovered: look at the waiting ones right away. */
  release = () => this.#look();

  /** How many tasks of this bot are waiting for the account. */
  waiting = (bot: string | undefined): number =>
    this.#o.store.delayed().filter(({ turn, account }) => account && turn.thread.bot === bot).length;

  /** How many times it has retried in a row. */
  #tries(turn: Turn): number {
    let n = 0;
    for (let t: Turn | undefined = turn; t; n++) {
      const before = numberOf(t, AGAIN);
      if (before === undefined) break;
      t = this.#o.store.turn(before);
    }
    return n;
  }

  #look() {
    const { store, bots } = this.#o;
    for (const { turn, at, account } of store.delayed()) {
      const late = Date.now() - at;
      if (account && this.#account(turn, late)) continue;
      if (late < 0) continue;
      if (bots.outages(turn)?.up() ?? true) this.#again(turn);
      else if (late > MAX_WAIT_MS) this.#lapse(turn);
    }
  }

  /**
   * A turn waiting for the account: released if it can run, stopped if it waited too long, otherwise the words on the
   * card are updated. Returns false without a backup account and before the reset; it then waits for the time.
   */
  #account(turn: Turn, late: number): boolean {
    const { bots, replies } = this.#o;
    const desk = bots.accounts(turn);
    const now = desk?.state(turn.sessionKey, this.#o.model(turn)) ?? { ready: true, spare: false };
    if (now.ready) {
      if (now.spare)
        replies.update(turn.replyId, (v) => {
          if (v.broke) v.broke = SWITCHED;
        });
      this.#again(turn);
      return true;
    }
    if (!desk?.holds) return false;
    const line = waitLine(now);
    if (late >= 0) this.#lapse(turn);
    else if (replies.view(turn.replyId).now !== line) replies.update(turn.replyId, { now: line }, true);
    return true;
  }

  #again({ id, replyId, threadKey }: Turn) {
    const { store, replies, busy, kick } = this.#o;
    store.delay(id, undefined);
    replies.update(replyId, (v) => {
      if (v.broke && !v.facts.includes(v.broke)) v.facts.push(v.broke);
      delete v.broke;
      Object.assign(v, busy(threadKey) ? { phase: 'queued' } : { now: tr`Continuing` });
    });
    kick(threadKey);
  }

  #lapse({ id, replyId }: Turn) {
    const { store, replies, follow, remind } = this.#o;
    const said = tr`It did not recover within 24 hours, so the task was not continued`;
    store.setStatus(id, 'interrupted', said);
    this.#gaveUp.add(replyId);
    replies.update(replyId, (v) => {
      delete v.broke;
      end(v, { how: 'failed', said }, 0);
    });
    follow(remind(replyId));
  }

  /**
   * The interruption is over; tells the admins what became of the interrupted tasks: which continue by themselves and
   * which need the requester to click "Retry". An empty string if there are none.
   */
  news(): string {
    const { store } = this.#o;
    const resuming = whose(store.delayed().map((d) => d.turn));
    const stuck = [...this.#gaveUp].flatMap((id) => store.latest(id) ?? []);
    this.#gaveUp.clear();
    const left = whose(stuck.filter((t) => t.status === 'failed' || t.status === 'interrupted'));
    return [
      resuming && tr`These interrupted tasks continue automatically: ${resuming}. `,
      left && tr`For these tasks the requester has to click "Retry": ${left}.`,
    ]
      .filter(Boolean)
      .join('');
  }
}

/**
 * All are used up and reset only after a day: no more waiting. If there is still a backup account to switch to, an
 * admin may click any time, so it waits the full day.
 */
const tooLate = ({ resetsAt, asking }: Extract<AccountState, { ready: false }>) =>
  !asking && resetsAt - Date.now() > MAX_WAIT_MS;

/**
 * Only whose and how many: the content of a task may come from a sensitive group (INV-04), and only the requester can
 * click "Retry".
 */
function whose(turns: Turn[]): string {
  const count = new Map<string, number>();
  for (const { commander } of turns) count.set(commander.name, (count.get(commander.name) ?? 0) + 1);
  return [...count].map(([name, n]) => tr`${n} from ${name}`).join(tr`, `);
}

/**
 * For the turn that retries by itself, explains the situation before the command, so the agent first checks how far it
 * got.
 */
export function againNote(turn: Turn, command: string): string {
  if (numberOf(turn, AGAIN) === undefined) return command;
  return [
    '(Team Harness) The network line or the model service was down, or the account ran out of quota, and the last round was not finished. It works again now, so the task continues automatically. First check how far it got, including file changes, commits, pushes and pull requests, so that nothing is done twice. Then finish the task and answer in full.',
    'Write access approved for the last round has expired. If a write is refused, it is requested again automatically.',
    `The interrupted command:\n${command}`,
  ].join('\n');
}
