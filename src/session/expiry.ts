// An approval nobody handles for 7 days lapses (INV-08; policy decides that): the card in the thread says so and the
// requester can ask again; the approvers' cards are replaced too.

import { tr } from '../lang/index.ts';
import { warning } from './asides.ts';
import type { PrivateCards } from './private-cards.ts';
import type { Replies } from './replies.ts';
import type { Wait } from './reply-view.ts';
import type { SessionStore } from './store.ts';

/** Same as in policy/tickets.ts. */
export const WAIT_DAYS = 7;
export const WAIT_MS = WAIT_DAYS * 24 * 3600_000;
const LOOK_MS = 10 * 60_000;
const LAPSED = tr`Not handled for ${WAIT_DAYS} days, so the approval request lapsed`;

export interface ExpiryOptions {
  store: SessionStore;
  replies: Replies;
  cards: PrivateCards;
  follow: (p: Promise<unknown>) => void;
  remind: (replyId: number) => Promise<void>;
  /** Those waiting for the requester to choose the conversation lapse as well (D-130). */
  cold: { lapse(): void };
  everyMs?: number | undefined;
}

export class Expiry {
  readonly #o: ExpiryOptions;
  #timer: NodeJS.Timeout | undefined;

  constructor(o: ExpiryOptions) {
    this.#o = o;
  }

  start() {
    this.#timer ??= setInterval(() => this.#look(), this.#o.everyMs ?? LOOK_MS).unref();
    this.#look();
  }

  stop() {
    clearInterval(this.#timer);
  }

  #look() {
    const { store, replies, cards, follow, remind } = this.#o;
    this.#o.cold.lapse();
    for (const id of replies.waiting()) {
      // Older cards did not record when the request was opened, so the time of the request counts.
      const since = (w: Wait) => w.at ?? store.latest(id)?.createdAt ?? Date.now();
      const late = replies.view(id).waits.filter((w) => Date.now() - since(w) > WAIT_MS);
      if (!late.length) continue;
      replies.update(id, (v) => {
        v.waits = v.waits.filter((w) => !late.some((l) => l.id === w.id));
        if (v.waits.length) v.facts.push(...late.map((w) => warning(tr`${w.asked ?? w.title}: ${LAPSED}.`)));
        else v.lapsed = LAPSED;
      });
      for (const w of late) follow(cards.replace(lapsedCard(w)));
      follow(remind(id));
    }
  }
}

const lapsedCard = ({ id, asked, title }: Wait) => ({
  ...{ id, tone: 'info' as const, title: asked ?? title },
  lines: [tr`${LAPSED}. Nothing to do here. The requester can ask again.`],
  ...{ panels: [], buttons: [] },
});
