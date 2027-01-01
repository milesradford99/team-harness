// Which repositories a turn gets (D-60, D-127): a task gets the list of those the group can read now and takes out what
// it needs; the front gets the latest of all of them every turn.
import type { AccessDesk, GroupKey, ResourceRef, SessionRepo } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { warning } from './asides.ts';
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
    const r = await this.#o.bots.shelf(turn).prepare(readable);
    this.#missing(turn, r.failed);
    return r;
  }

  #missing(turn: Turn, failed: ResourceRef[]) {
    if (!failed.length) return;
    const { desk, replies, log } = this.#o;
    log(tr`Cannot fetch these repositories, so they were not prepared: ${failed.map(keyOf).join(tr`, `)}`);
    const names = failed.map((ref) => desk.nameOf(ref)).join(tr`, `);
    replies.update(turn.replyId, (v) =>
      v.facts.push(warning(tr`${names} cannot be read right now, so the answer may not include what is there.`)),
    );
  }

  /**
   * What a task can use, as of this turn: repositories opened to the group later are added, and those it may no longer
   * read are left out (D-127). Every one ever given is remembered with its place, because it may have been taken out
   * there.
   */
  async repos(turn: Turn): Promise<SessionRepo[]> {
    const { store, bots } = this.#o;
    const had = store.topic(turn.threadKey)?.repos;
    const { repos, failed } = await bots.shelf(turn).list(this.#readable(turn), had ?? []);
    // Said once per thread, not in every turn.
    if (!had) this.#missing(turn, failed);
    const now = new Set(repos.map((r) => keyOf(r.ref)));
    store.setRepos(turn.threadKey, [...(had ?? []).filter((r) => !now.has(keyOf(r.ref))), ...repos]);
    return repos;
  }
}
