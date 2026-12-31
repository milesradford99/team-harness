// Placing repositories in advance (D-60): a thread's first turn prepares those the group can read, and later turns get
// the same ones; the front gets the latest every turn.
import type { AccessDesk, GroupKey, ResourceRef, SessionRepo } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Bots } from './bots.ts';
import type { Replies } from './replies.ts';
import type { SessionStore, Turn } from './store.ts';

/** If the front's repositories were updated within this time, they are not updated again. */
const FRESH_MS = 60_000;
const keyOf = (r: ResourceRef) => `${r.system}/${r.name}`;

export interface TopicReposOptions {
  desk: AccessDesk;
  bots: Bots;
  store: SessionStore;
  replies: Replies;
  scope: (turn: Turn) => GroupKey;
  log: (msg: string) => void;
}

export class TopicRepos {
  readonly #o: TopicReposOptions;
  readonly #fresh = new Map<string, { at: number; names: string; repos: SessionRepo[] }>();

  constructor(o: TopicReposOptions) {
    this.#o = o;
  }

  /**
   * The front uses the latest every turn (D-69). Those just updated are not updated again, so a few messages in a row
   * do not wait each time.
   */
  async latest(turn: Turn): Promise<SessionRepo[]> {
    const place = `${this.#o.scope(turn)}#${turn.thread.bot ?? ''}`;
    const had = this.#fresh.get(place);
    const readable = this.#readable(turn);
    const names = readable.map(keyOf).join('\n');
    if (had?.names === names && Date.now() - had.at < FRESH_MS) return had.repos;
    const { repos } = await this.#prepare(turn, readable);
    this.#fresh.set(place, { at: Date.now(), names, repos });
    return repos;
  }

  #readable = (turn: Turn) => this.#o.desk.readable(this.#o.scope(turn), turn.thread.bot);

  async #prepare(turn: Turn, readable: ResourceRef[]) {
    const { desk, bots, replies, log } = this.#o;
    const r = await bots.shelf(turn).prepare(readable);
    if (r.failed.length) {
      log(tr`Cannot fetch these repositories, so they were not prepared: ${r.failed.map(keyOf).join(tr`, `)}`);
      const names = r.failed.map((ref) => desk.nameOf(ref)).join(tr`, `);
      replies.update(turn.replyId, (v) =>
        v.facts.push(tr`${names} cannot be read right now, so the answer may not include what is there.`),
      );
    }
    return r;
  }

  /**
   * A thread's first turn prepares the repositories this group can read; later turns get the same ones, minus those it
   * may no longer read.
   */
  async repos(turn: Turn): Promise<SessionRepo[]> {
    const { store } = this.#o;
    const readable = this.#readable(turn);
    const topic = store.topic(turn.threadKey);
    let repos = topic?.repos;
    if (!repos) {
      // A thread from before repositories were placed in advance already has a working directory, so nothing is added
      // to it.
      repos = topic?.agentSessionId && !topic.recycled ? [] : (await this.#prepare(turn, readable)).repos;
      store.setRepos(turn.threadKey, repos);
    }
    const names = new Set(readable.map(keyOf));
    return repos.filter((r) => names.has(keyOf(r.ref)));
  }
}
