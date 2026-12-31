// Writes what is being waited for and followed onto the request's card (D-70, D-110): always rewritten from the
// registrations, without a copy.
import type { Replies } from './replies.ts';
import type { ReplyView } from './reply-view.ts';
import type { SessionStore } from './store.ts';
import { titleOf } from './wait-events.ts';
import type { PendingWait, WaitEnd, WaitStore } from './wait-store.ts';

/**
 * The task is waiting for its result and only then counts as done. Followed pull requests and services that keep
 * running are not such.
 */
export const awaited = ({ kind }: Pick<PendingWait, 'kind'>): boolean => kind !== 'follow' && kind !== 'serve';

export interface WaitCardsOptions {
  waits: WaitStore;
  store: SessionStore;
  replies: Replies;
  follow: (p: Promise<unknown>) => void;
}

export class WaitCards {
  readonly #o: WaitCardsOptions;

  constructor(o: WaitCardsOptions) {
    this.#o = o;
  }

  replyOf = ({ turnId }: Pick<PendingWait, 'turnId'>): number | undefined => this.#o.store.turn(turnId)?.replyId;

  /** What this request is waiting for and following now. */
  of(replyId: number): PendingWait[] {
    const key = this.#o.store.turn(replyId)?.threadKey;
    return key === undefined ? [] : this.#o.waits.waiting(key).filter((w) => this.replyOf(w) === replyId);
  }

  lists(replyId: number): Pick<ReplyView, 'watching' | 'following' | 'serving'> {
    const all = this.of(replyId);
    const listed = (is: (w: PendingWait) => boolean) =>
      all.filter(is).map((w) => ({ id: w.id, title: titleOf(w), ...(w.job ? { job: true as const } : {}) }));
    return {
      watching: listed(awaited),
      following: listed((w) => w.kind === 'follow'),
      serving: listed((w) => w.kind === 'serve'),
    };
  }

  /** It started waiting, or for something else: update at once. */
  update(replyId: number | undefined) {
    if (replyId !== undefined) this.#o.replies.update(replyId, this.lists(replyId));
  }

  /** A change in following is not a new result of the task; only the card changes and nobody is notified. */
  touch(replyId: number, fact?: string, rested?: ReplyView['rested']) {
    const { replies, follow } = this.#o;
    const { facts } = replies.view(replyId);
    const more = { ...(fact ? { facts: [...facts, fact] } : {}), ...(rested ? { rested } : {}) };
    follow(replies.touch(replyId, { ...this.lists(replyId), ...more }));
  }

  /** No longer waits for this. fact: the reason on the card; said: only recorded, not on the card. */
  end(w: PendingWait, how: WaitEnd, fact?: string, said = fact ?? ''): boolean {
    if (!this.#o.waits.end(w.id, how, said)) return false;
    this.#show(w, how, fact);
    return true;
  }

  /** The registration ended elsewhere but the card still lists it; fix that. */
  catchUp(w: PendingWait, how: WaitEnd, fact: string) {
    const replyId = this.replyOf(w);
    if (replyId === undefined) return;
    const { watching = [], serving = [] } = this.#o.replies.view(replyId);
    if ([...watching, ...serving].some(({ id }) => id === w.id)) this.#show(w, how, fact);
  }

  /** The registration was changed elsewhere and the card still shows the old one; update it. */
  retitle(w: PendingWait) {
    const replyId = this.replyOf(w);
    if (replyId === undefined) return;
    const shown = this.#o.replies.view(replyId).serving?.find(({ id }) => id === w.id);
    if (shown && shown.title !== titleOf(w)) this.touch(replyId);
  }

  #show(w: PendingWait, how: WaitEnd, fact: string | undefined) {
    const replyId = this.replyOf(w);
    if (replyId === undefined) return;
    if (!awaited(w)) this.touch(replyId, fact, how === 'idle' ? [{ id: w.id, title: titleOf(w) }] : undefined);
    else
      this.#o.replies.update(replyId, (v) => {
        Object.assign(v, this.lists(replyId));
        if (fact) v.facts.push(fact);
      });
  }
}
