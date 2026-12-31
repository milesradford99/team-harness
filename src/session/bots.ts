// Every bot has its own agent, model and way of fetching repositories (D-88): which one handles a turn depends only on
// which bot the thread belongs to (INV-19).
import type { ComputerDesk, Executor, RepoShelf, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { AccountDesk } from './account-wait.ts';
import type { Outages } from './retries.ts';

/**
 * What has to be carried over when one thread is derived from another: without it, another bot would do the talking.
 */
export const sameBot = ({ private: dm, bot }: ThreadRef): Pick<ThreadRef, 'private' | 'bot'> => ({
  ...(dm ? { private: dm } : {}),
  ...(bot ? { bot } : {}),
});

/** What belongs to one bot. */
export interface Seat {
  executor: Executor;
  /** Repositories placed in advance (implemented by config). */
  shelf: RepoShelf;
  /**
   * Its tasks can be done on the requester's computer (implemented by computers, D-85); missing if not enabled, or for
   * Pi in the sandbox.
   */
  computers?: ComputerDesk | undefined;
  /**
   * Whether to retry by itself after a short interruption of model requests; without it, the requester always has to
   * click "Retry".
   */
  outages?: Outages | undefined;
  /**
   * Only with registered subscription accounts: whether to go on with another one when the quota is used up (D-105).
   */
  accounts?: AccountDesk | undefined;
}

/** One for every bot. The first one is separate, the others are by the number of their Feishu app. */
export interface Crew {
  first: Seat;
  others: Record<string, Seat>;
}

/** If the turn is known and running, look at the one it is using. */
export type Of = { thread: ThreadRef; id?: number };

/** All bots wired up from one configuration, and how many turns are using it now. */
interface Generation extends Crew {
  turns: number;
  /** Once it has been replaced, when the last turn is done. */
  idle: PromiseWithResolvers<void>;
}

const generation = ({ first, others }: Crew): Generation => ({
  ...{ first, others, turns: 0, idle: Promise.withResolvers<void>() },
});

/**
 * A new configuration replaces the set (D-109): turns that start later use the new one; turns already running keep
 * their old one until they finish.
 */
export class Bots {
  #now: Generation;
  /** Which set each running turn uses. */
  readonly #during = new Map<number, Generation>();

  constructor(crew: Crew) {
    this.#now = generation(crew);
  }

  /** Replaces the set; what it returns resolves when nobody uses the old one any more. */
  replace(crew: Crew): Promise<void> {
    const old = this.#now;
    this.#now = generation(crew);
    if (!old.turns) old.idle.resolve();
    return old.idle.promise;
  }

  /** From now on this turn uses the current set, and keeps it even if it is replaced, until release. */
  pin({ id }: { id: number }) {
    this.release(id);
    this.#now.turns++;
    this.#during.set(id, this.#now);
  }

  /** The configuration was replaced after pin. */
  moved = ({ id }: { id: number }): boolean => this.#during.get(id) !== this.#now;

  release(id: number) {
    const used = this.#during.get(id);
    if (!used) return;
    this.#during.delete(id);
    if (!--used.turns && used !== this.#now) used.idle.resolve();
  }

  /** The numbers of all bots; the first one is undefined. */
  all = (): (string | undefined)[] => [undefined, ...Object.keys(this.#now.others)];

  #seat({ thread: { bot }, id }: Of): Seat | undefined {
    const { first, others } = (id !== undefined && this.#during.get(id)) || this.#now;
    if (!bot) return first;
    return Object.hasOwn(others, bot) ? others[bot] : undefined;
  }

  #must(turn: Of): Seat {
    const found = this.#seat(turn);
    if (!found) throw new Error(tr`Bot ${turn.thread.bot} has been deleted or paused`);
    return found;
  }

  /** Whether this bot still exists: tasks of a deleted or paused one must not go to another bot. */
  serves = (thread: ThreadRef): boolean => !!this.#seat({ thread });

  of = (turn: Of): Executor => this.#must(turn).executor;

  /** Runs in the sandbox, not directly. Whether read-only can be guaranteed depends on the sandbox alone. */
  boxed = (turn: Of): boolean => this.#must(turn).executor.canReadOnly;

  shelf = (turn: Of): RepoShelf => this.#must(turn).shelf;

  computers = (turn: Of): ComputerDesk | undefined => this.#seat(turn)?.computers;

  outages = (turn: Of): Outages | undefined => this.#seat(turn)?.outages;

  accounts = (turn: Of): AccountDesk | undefined => this.#seat(turn)?.accounts;

  /** Only for cleaning up processes and directories: the first bot does it for bots that are gone. */
  cleaner = (turn: Of): Executor => (this.#seat(turn) ?? this.#now.first).executor;

  /** Attachments are deleted by session id alone; which bot it was does not matter. */
  clearFiles = (sessionKey: string): boolean => this.#now.first.executor.clearFiles(sessionKey);
}
