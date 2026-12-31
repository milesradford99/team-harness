// Background tasks (D-102): start, look at and stop them for the agent, wake the original task when one ends, and bring
// services back up after the machine restarts.
// They are registered in the table for waits (wait-store.ts) and share waking up, limits and cards with waits and
// followed pull requests; how they run is in background.ts in executor.
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BackgroundJobs, Identity, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { BACKGROUND_TOOLS, FOREVER, MAX_JOBS } from './background-guide.ts';
import { asked, type Ended, endText, type Input } from './background-text.ts';
import type { Bots } from './bots.ts';
import { clock } from './clock.ts';
import { pastJobs } from './past-jobs.ts';
import type { Replies } from './replies.ts';
import { isRun } from './scheduling.ts';
import type { SessionStore, Turn } from './store.ts';
import { WAKE } from './turn-kinds.ts';
import type { WaitCards } from './wait-cards.ts';
import { type Found, MAX_WAKES, TIRED } from './wait-clock.ts';
import { logText, titleOf } from './wait-events.ts';
import type { Job, PendingWait, WaitStore } from './wait-store.ts';

const HOUR = 3600_000;
/**
 * How long to wait for it to be ready after starting; if it takes longer (dependencies have to be installed first), the
 * agent looks again later.
 */
const READY_MS = 30_000;
/** A mistyped command mostly exits at once; waiting this long tells the agent right away, without another turn. */
const SOON_MS = 2000;
const LOOK_MS = 250;

export interface BackgroundOptions {
  /** Missing if this machine cannot do it. */
  background?: BackgroundJobs | undefined;
  bots: Pick<Bots, 'of'>;
  waits: WaitStore;
  store: SessionStore;
  replies: Replies;
  cards: WaitCards;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

type Running = PendingWait & { job: Job };

const isJob = (w: PendingWait): w is Running => !!w.job;

export class Background {
  readonly #o: BackgroundOptions;
  /**
   * One that is being started is watched by the tool, so the periodic look skips it: it has no unit yet, which does not
   * mean it was interrupted.
   */
  readonly #starting = new Set<string>();

  constructor(o: BackgroundOptions) {
    this.#o = o;
  }

  /** When the service starts: stop those that are not registered. */
  start() {
    const { background, waits, follow } = this.#o;
    if (background) follow(background.tidy((key) => waits.waiting().some((w) => w.job?.key === key)));
  }

  /**
   * For ones an admin stopped or gave a new end time in the admin console (past-jobs.ts), the process and the
   * registration are already taken care of; here only the card is updated.
   */
  catchUp() {
    for (const w of pastJobs(this.#o.waits)) {
      if (!w.ended) this.#o.cards.retitle(w);
      else if (w.ended.how === 'cancelled') this.#o.cards.catchUp(w, 'cancelled', w.ended.said);
    }
  }

  /**
   * The tools for this turn; none for bots in the sandbox or threads of scheduled tasks. They belong to this turn,
   * whatever the agent says.
   */
  tools(turn: Turn): TurnTool[] {
    const { background, bots } = this.#o;
    const dir = bots.of(turn).background?.(turn.sessionKey);
    if (!background || dir === undefined || isRun(turn.threadKey)) return [];
    const { run, check, stop } = BACKGROUND_TOOLS;
    return [
      { ...run, call: (input) => this.#run(background, turn, dir, input) },
      { ...check, call: ({ name }) => this.#check(background, turn, name) },
      { ...stop, call: ({ name }) => this.#stop(background, turn, name) },
    ];
  }

  #mine = (threadKey: string): Running[] => this.#o.waits.waiting(threadKey).filter(isJob);

  #named(turn: Turn, name: Input[string]): Running {
    const mine = this.#mine(turn.threadKey);
    const found = mine.find((w) => w.job.name === String(name ?? '').trim());
    if (found) return found;
    const all = mine.map((w) => w.job.name).join(', ');
    throw new Error(
      `There is no background job with this name. ${all ? `Running: ${all}.` : 'None is running in this thread.'}`,
    );
  }

  async #run(jobs: BackgroundJobs, turn: Turn, dir: string, input: Input): Promise<string> {
    const { store, waits, cards } = this.#o;
    const { kind, name, command, port, hours, always, next } = asked(input);
    const mine = this.#mine(turn.threadKey);
    const old = mine.find((w) => w.job.name === name);
    if (mine.length - Number(!!old) >= MAX_JOBS) {
      const all = mine.map((w) => w.job.name).join(', ');
      throw new Error(
        `At most ${MAX_JOBS} background jobs can run in one thread. Running: ${all}. Stop one that is no longer needed first.`,
      );
    }
    // Each may wake the task once later, so they count together; a service that crashes, gets fixed and crashes again
    // also stops here.
    const left = waits.waiting(turn.threadKey).filter((w) => w.kind !== 'follow' && w.id !== old?.id).length;
    if (store.countSinceHuman(turn.threadKey, WAKE) + left >= MAX_WAKES) {
      this.#o.replies.update(turn.replyId, { paused: TIRED });
      throw new Error(
        `This task has already continued automatically ${MAX_WAKES} times in a row, so no more can be started. Report where things stand and end the round; the requester decides whether to continue.`,
      );
    }
    if (old) await this.#halt(jobs, old);
    if (port && (await jobs.address(port)))
      throw new Error(`Port ${port} is used by another program. Choose another one.`);

    // No duration given when it is restarted after an update or a fix: one that runs indefinitely stays so and does not
    // quietly go back to 24 hours.
    const last = pastJobs(waits).find((w) => w.threadKey === turn.threadKey && w.job.name === name);
    const kept = kind === 'serve' && input.hours === undefined && last?.until === FOREVER;
    const until = always || kept ? FOREVER : Date.now() + hours * HOUR;
    const key = randomBytes(6).toString('hex');
    const job: Job = { key, name, command, dir, ...(port ? { port } : {}) };
    const at = { turnId: turn.id, threadKey: turn.threadKey, movedAt: Date.now(), follow: false };
    this.#starting.add(key);
    try {
      // Register first, then start: if the service stops in between, the next start handles it by its registration and
      // no unclaimed process is left behind.
      const w = waits.add({ ...at, kind, until, next, job }) as Running;
      try {
        await this.#launch(jobs, w);
      } catch (e) {
        waits.end(w.id, 'dropped', (e as Error).message);
        throw new Error(`Could not start it: ${(e as Error).message}`);
      }
      return await (kind === 'serve' ? this.#ready(jobs, w) : this.#soon(jobs, w));
    } finally {
      this.#starting.delete(key);
      cards.update(turn.replyId);
    }
  }

  /**
   * Someone may click Stop while it is starting, when there is no process to stop yet, so look again after starting:
   * nothing unregistered is left behind (INV-09).
   */
  async #launch(jobs: BackgroundJobs, { id, kind, until, job: { key, command, dir } }: Running) {
    await jobs.start({ key, command, dir, serve: kind === 'serve', until });
    if (this.#o.waits.live(id)) return;
    await jobs.stop(key);
    throw new Error('someone stopped it while it was starting');
  }

  /** A command just started: if it ended right away, say so now. */
  async #soon(jobs: BackgroundJobs, w: Running): Promise<string> {
    for (const until = Date.now() + SOON_MS; Date.now() < until; await delay(LOOK_MS)) {
      const s = await jobs.look(w.job.key);
      if (s.state !== 'running') return this.#over(jobs, w, s);
    }
    return `Started: ${titleOf(w)}. A new round starts automatically when it ends. Report where things stand and end this round instead of waiting.`;
  }

  async #ready(jobs: BackgroundJobs, w: Running): Promise<string> {
    for (const until = Date.now() + READY_MS; Date.now() < until; await delay(LOOK_MS)) {
      const s = await jobs.look(w.job.key);
      if (s.state !== 'running') return this.#over(jobs, w, s);
      if (!(await this.#found(jobs, w))) continue;
      const who = w.job.inside
        ? 'Colleagues on the internal network can open it.'
        : 'Only the server itself can open it. For colleagues to open it, make it listen on 0.0.0.0 and start it again under the same name.';
      return `Ready: ${titleOf(w)}. ${who}`;
    }
    const wait = 'Look again later with check_background, or if the port is wrong, start it again under the same name';
    return `Started and still running, but port ${w.job.port} did not respond within ${READY_MS / 1000} seconds. ${wait}.\n${logText(jobs.log(w.job.key))}`;
  }

  /** The port is reachable: note the address. */
  async #found(jobs: BackgroundJobs, w: Running): Promise<boolean> {
    const at = w.job.port ? await jobs.address(w.job.port) : undefined;
    const live = at && this.#o.waits.live(w.id);
    if (!live) return false;
    Object.assign(w.job, at);
    this.#o.waits.save({ ...live, job: w.job });
    return true;
  }

  /** The agent read the result on the spot, so it need not be woken. */
  #over(jobs: BackgroundJobs, w: Running, s: Ended): string {
    const said = endText(w, s);
    this.#o.cards.end(w, 'done', undefined, said);
    return `${said}.\n${logText(jobs.log(w.job.key))}`;
  }

  async #check(jobs: BackgroundJobs, turn: Turn, name: Input[string]): Promise<string> {
    if (name) {
      const w = this.#named(turn, name);
      const s = await jobs.look(w.job.key);
      if (s.state !== 'running') return this.#over(jobs, w, s);
      if (!w.job.url) await this.#found(jobs, w);
      return `Running: ${titleOf(w)}.\n${logText(jobs.log(w.job.key))}`;
    }
    const lines = await Promise.all(
      this.#mine(turn.threadKey).map(async (w) => {
        const s = await jobs.look(w.job.key);
        return `- ${s.state === 'running' ? `Running: ${titleOf(w)}` : endText(w, s)}`;
      }),
    );
    return lines.join('\n') || 'No background job is running in this thread.';
  }

  async #stop(jobs: BackgroundJobs, turn: Turn, name: Input[string]): Promise<string> {
    const w = this.#named(turn, name);
    await this.#halt(jobs, w);
    return `Stopped "${w.job.name}".`;
  }

  /**
   * Only unregistered once it has really stopped: one that cannot be stopped stays on the card and can be stopped
   * again.
   */
  async #halt(jobs: BackgroundJobs, w: Running) {
    await jobs.stop(w.job.key);
    this.#o.cards.end(w, 'cancelled', undefined, tr`stopped by the agent`);
  }

  /** Someone clicked Stop: the card changes at once, the process stops shortly after. */
  kill(w: PendingWait) {
    const { background, cards, follow, log } = this.#o;
    if (!w.job || !background) return;
    const { key, name } = w.job;
    const failed = (e: Error) => {
      log(tr`Cannot stop the background task ${key}: ${e.message}`);
      const replyId = cards.replyOf(w);
      const late =
        w.until === FOREVER
          ? tr`Ask an admin to stop it again in the admin console`
          : tr`It stops automatically at ${clock(w.until)} at the latest`;
      if (replyId !== undefined) cards.touch(replyId, tr`"${name}" could not be stopped. ${late}.`);
    };
    follow(background.stop(key).catch(failed));
  }

  /** Anyone who sees the card can stop the services on it; the card says who did. */
  unserve(replyId: number, by: Identity): boolean {
    const mine = this.#o.cards.of(replyId).filter((w) => w.kind === 'serve');
    for (const w of mine) {
      if (this.#o.cards.end(w, 'cancelled', tr`${by.name} stopped the background service "${w.job?.name}".`))
        this.kill(w);
    }
    return mine.length > 0;
  }

  /**
   * Looks at it from time to time. Returns what to tell the agent once there is a result; throws if it cannot be
   * checked, to be tried again next time.
   */
  async look(w: PendingWait): Promise<Found | undefined> {
    const { background: jobs, waits, cards } = this.#o;
    if (!jobs || !isJob(w) || this.#starting.has(w.job.key)) return undefined;
    const { job, kind, until, id, next } = w;
    let s = await jobs.look(job.key);
    const late = Date.now() >= until;
    if (s.state === 'running') {
      if (!late) return this.#late(jobs, w);
      await jobs.stop(job.key);
      s = { state: 'ended', how: 'timeout' };
    }
    // While checking, the agent may have stopped it or read the result itself.
    if (!waits.live(id)) return undefined;
    let said = endText(w, s);
    if (s.state === 'gone' && kind === 'serve' && !late) {
      const failed = await this.#launch(jobs, w).catch((e: Error) => e);
      if (!failed || !waits.live(id)) return undefined;
      said = tr`The background service "${job.name}" was interrupted and could not be started again: ${failed.message}`;
    }
    // The task was stopped by someone; its service stopping does not start it again either.
    if (kind === 'serve' && waits.halted(w.threadKey)) {
      cards.end(w, 'done', tr`${said}.`);
      return undefined;
    }
    return { id, events: [{ said, next, log: jobs.log(job.key) }] };
  }

  /** One that was not ready when it started is added to the card once it can be reached. */
  async #late(jobs: BackgroundJobs, w: Running): Promise<undefined> {
    if (w.kind !== 'serve' || w.job.url || !(await this.#found(jobs, w))) return;
    const replyId = this.#o.cards.replyOf(w);
    if (replyId !== undefined) this.#o.cards.touch(replyId);
  }
}
