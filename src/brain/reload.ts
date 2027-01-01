// Uses a changed configuration at once, without a restart (D-109): looks at config.json and the credentials needed at
// startup every now and then, and replaces only what changed.
// Everything new is prepared first and switched to in one go when all of it works; if one part does not, nothing is
// replaced, it goes on as before, and the reason is recorded for the web pages.
// Running tasks keep the old one until they finish (session/bots.ts), and only then is it closed.

import type { Swap } from '../channels/index.ts';
import type { Computers } from '../computers/index.ts';
import { type Bot, everyBot, readSettings, type Settings, usesAccount } from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory } from '../policy/index.ts';
import type { SessionManager } from '../session/index.ts';
import type { TaskPage } from '../task-page/index.ts';
import { appliedLog, askedAgain, canonical, fingerprint, keysOf } from './applied.ts';
import { type BrainChannel, channelKind } from './channel.ts';
import { onComputers, openComputers } from './computers.ts';
import { type Harness, openHarness } from './harness.ts';
import type { Later } from './sandboxed.ts';
import type { Generation, Seats } from './seats.ts';
import { directVars } from './service.ts';
import type { State } from './state.ts';
import { taskPageFor } from './task-page.ts';
import { useZone } from './zone.ts';

const LOOK_MS = 500;
/**
 * If switching failed (Feishu or the Harness repository cannot be reached), it tries again by itself after this long.
 */
const RETRY_MS = 60_000;

/** What is in use under the present configuration. This is what a switch replaces. */
export interface Using {
  settings: Settings;
  generation: Generation;
  harness: Harness | undefined;
  computers: Computers | undefined;
  taskPage: TaskPage | undefined;
}

export interface ReloadOptions {
  state: State;
  using: Using;
  seats: Seats;
  channel: BrainChannel;
  sessions: SessionManager;
  later: Later;
  /** The Harness repository was replaced, or its latest version was fetched. */
  refreshed: () => void;
}

/**
 * Which parts of the configuration each one looks at; if that part did not change, it is left alone. A new setting that
 * is read at startup has to be added to the one it belongs to, or changing it has no effect.
 */
function partsOf(state: State, s: Settings) {
  const bots = everyBot(s);
  const keys = keysOf(state, s);
  const run = ({ id, settings: { feishu: _, accounts: _a, taskPage: _t, timezone: _z, ...own } }: Bot) => ({
    id,
    ...own,
  });
  return {
    crew: canonical([bots.map(run), keys.line, askedAgain(state.db)]),
    channel: canonical([bots.map(({ id, settings: { feishu } }) => ({ id, ...feishu })), keys.feishu]),
    computers: canonical([s.computers, bots.some(onComputers)]),
    taskPage: canonical(s.taskPage),
    harness: canonical(s.harness),
  };
}

/** These are fixed when the process starts and need a restart. */
function whyRestart(started: Settings, now: Settings): string | undefined {
  if (channelKind(started) !== channelKind(now)) return tr`The channel for receiving messages was changed`;
  if ((started.language ?? 'zh') !== (now.language ?? 'zh')) return tr`The language was changed`;
  if (canonical(directVars(started)) !== canonical(directVars(now)))
    return tr`The environment variables in direct.env were changed`;
  return undefined;
}

export class Reload {
  readonly #o: ReloadOptions;
  readonly #started: Settings;
  readonly #names: AccessHistory;
  readonly #log: ReturnType<typeof appliedLog>;
  /** Replaced, but still used by tasks. */
  readonly #retired = new Set<Generation>();
  #parts: ReturnType<typeof partsOf>;
  /** The one it last looked at, and its outcome. */
  #last: { print: string; at: number; problem?: string; restart?: string } = { print: '', at: 0 };
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(o: ReloadOptions) {
    this.#o = o;
    this.#started = o.using.settings;
    this.#names = new AccessHistory(o.state.db);
    this.#log = appliedLog(o.state);
    this.#parts = partsOf(o.state, this.#started);
  }

  /** Watches from now on. Changes made during startup are taken up this time. */
  async start() {
    await this.#look();
    const next = () => {
      this.#timer = setTimeout(async () => {
        await this.#look().catch((e: Error) =>
          console.error(tr`[Settings] Cannot check whether the settings changed: ${e.message}`),
        );
        if (!this.#stopped) next();
      }, LOOK_MS);
    };
    next();
  }

  /** The service is about to exit: closes both what is in use and what was replaced. */
  async stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    const { taskPage, computers, harness, generation } = this.#o.using;
    taskPage?.close();
    computers?.close();
    harness?.stop();
    await Promise.all([generation, ...this.#retired].map((g) => g.close()));
  }

  async #look() {
    const { state } = this.#o;
    const last = this.#last;
    let now: typeof last = { print: 'unreadable', at: Date.now() };
    try {
      now.print = fingerprint(state, this.#log.salt);
      const again = last.problem !== undefined && now.at - last.at > RETRY_MS;
      if (now.print === last.print && !again) return;
      const next = readSettings(state.dataDir);
      if (!next) throw new Error(tr`config.json does not exist`);
      const restart = whyRestart(this.#started, next);
      if (restart) now.restart = restart;
      else await this.#apply(next);
      if (last.print)
        console.info(
          restart
            ? tr`[Settings] ${restart}. This takes effect after a restart`
            : tr`[Settings] The new settings are in effect`,
        );
    } catch (e) {
      now = { ...now, at: Date.now(), problem: (e as Error).message };
      if (now.print !== last.print || now.problem !== last.problem)
        console.error(
          tr`[Settings] The new settings are not in effect and the previous ones are still used: ${now.problem}`,
        );
    }
    this.#last = now;
    if (!this.#stopped) this.#write();
  }

  #write() {
    const old = [...this.#retired].flatMap((g) => g.bots.map((b) => b.settings));
    const ids = new Set(old.flatMap((s) => Object.keys(s.accounts ?? {}).filter((id) => usesAccount(s, id))));
    const { print, at: _, ...outcome } = this.#last;
    const bots = everyBot(this.#o.using.settings).map((b) => b.id ?? '');
    this.#log.write(print, { ...outcome, busy: [...ids], bots });
  }

  async #apply(next: Settings) {
    const { state, using, seats, channel, sessions, later, refreshed } = this.#o;
    const to = partsOf(state, next);
    const moved = (part: keyof typeof to) => to[part] !== this.#parts[part];
    const bots = everyBot(next);
    for (const { id, name } of bots) if (id && name) this.#names.remember(`bot:${id}`, name);

    const old = { ...using };
    const fresh = { ...using, settings: next };
    if (moved('harness')) fresh.harness = next.harness ? await openHarness(state, next.harness, refreshed) : undefined;
    if (moved('computers')) fresh.computers = openComputers(state, bots, later);
    if (moved('taskPage')) fresh.taskPage = taskPageFor(state, next, channel, () => sessions.inbox);
    if (moved('crew') || moved('computers')) fresh.generation = await seats.open(next, fresh.computers);
    const { generation } = fresh;
    const renewed = generation !== old.generation;
    let swap: Swap | undefined;
    try {
      if (moved('channel')) swap = await channel.change(next);
    } catch (e) {
      if (renewed) await generation.close();
      throw e;
    }

    // Nothing may be awaited from here to sessions.change: the access rules, executors and channels have to be switched
    // together.
    const drop = swap?.();
    if (renewed) generation.use();
    Object.assign(using, fresh);
    useZone(next.timezone);
    const done = sessions.change({ crew: generation, book: fresh.harness?.book, taskPage: fresh.taskPage });
    this.#parts = to;
    this.#reopen(old, fresh);
    if (renewed) this.#retire(old.generation, done, drop);
    else drop?.();
  }

  /** The port is fixed, so the old one closes before the new one opens. Tasks running on members' computers stop. */
  #reopen(old: Using, now: Using) {
    if (now.computers !== old.computers) {
      old.computers?.close();
      now.computers?.open();
    }
    if (now.taskPage !== old.taskPage) {
      old.taskPage?.close();
      now.taskPage?.open();
    }
    if (now.harness !== old.harness) {
      old.harness?.stop();
      now.harness?.follow(this.#o.later.alarm);
      this.#o.refreshed();
    }
  }

  /** Closed once all tasks using it have finished. */
  #retire(old: Generation, done: Promise<void>, drop: (() => void) | undefined) {
    this.#retired.add(old);
    void done
      .then(async () => {
        drop?.();
        this.#retired.delete(old);
        if (this.#stopped) return;
        this.#write();
        await old.close();
      })
      .catch((e: Error) => console.error(tr`[Settings] Cannot close the replaced settings: ${e.message}`));
  }
}
