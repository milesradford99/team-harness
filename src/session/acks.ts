// "Got it" (D-96): a task that has stopped is only settled once the requester clicks this. It is kept in the state of
// the request itself, so the card in the thread, the message in the main chat and the web page share one copy.
// A new result starts the state over, so the button shows up again.
import type { Card, CardButton, CardFeedback, Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Replies } from './replies.ts';
import type { ReplyView } from './reply-view.ts';
import { sameOne } from './running.ts';
import type { SessionStore } from './store.ts';
import { ENDED, numberOf } from './turn-kinds.ts';

export const SEEN = 'seen';
const BUTTON: CardButton = { label: tr`Got it`, value: SEEN, style: 'quiet' };

/** It stopped, not by the requester, and it is not waiting for an approval or for checks. */
export const settled = (v: ReplyView): boolean =>
  v.phase === 'ended' && v.ending.how !== 'stopped' && !v.waits.length && !v.watching?.length;

/**
 * It finished and there is nothing unexpected for the requester to know: no error, no question, nobody to wait for, and
 * nothing requested that fell through.
 */
export const smooth = (v: ReplyView): boolean =>
  v.ending.how === 'ok' && !v.asking && !v.waits.length && !v.paused && !v.denied && !v.lapsed;

export interface AcksOptions {
  store: SessionStore;
  replies: Replies;
  follow: (p: Promise<unknown>) => void;
}

export class Acks {
  readonly #o: AcksOptions;

  constructor(o: AcksOptions) {
    this.#o = o;
  }

  /**
   * Which request's result this card is about: the task's own when the front reports it, none when the front just
   * answered something itself.
   */
  #about(id: number): number | undefined {
    const { store } = this.#o;
    const first = store.turn(id);
    if (!first || first.thread.thread) return first && id;
    const told = store.turn(numberOf(first, ENDED) ?? 0);
    // The task has run again since, so what was reported here is not the latest.
    return told && store.latest(told.replyId)?.id === told.id ? told.replyId : undefined;
  }

  /** The button is only there if it can be clicked. Not while an answer is awaited: answering settles it. */
  dress = (id: number, v: ReplyView, card: Card): Card => {
    if (v.phase !== 'ended') return card;
    const about = this.#about(id);
    const real = about === id ? v : about && this.#o.replies.view(about);
    if (!about || !real || !settled(real) || real.seen || real.asking) return card;
    // It only handled messages from other tasks; nothing for the requester to read.
    if (smooth(real) && this.#o.store.unasked(about)) return card;
    return { ...card, buttons: [...card.buttons, BUTTON] };
  };

  press(id: number, by: Identity): CardFeedback {
    const { store, replies } = this.#o;
    const about = this.#about(id);
    const first = about && store.turn(about);
    if (!about || !first) return { ok: false, text: tr`This task has moved on` };
    if (!sameOne(first.commander, by)) return { ok: false, text: tr`Only ${first.commander.name} can confirm this` };
    const v = replies.view(about);
    if (!settled(v)) return { ok: false, text: tr`This task has moved on` };
    if (!v.seen) this.#set(about, true);
    return { ok: true, text: tr`Confirmed` };
  }

  /** Undoes the last "Got it". */
  undo(id: number, by: Identity): CardFeedback {
    const { store, replies } = this.#o;
    const first = store.turn(id);
    if (!first || !sameOne(first.commander, by) || !replies.view(id).seen)
      return { ok: false, text: tr`This cannot be undone` };
    this.#set(id, false);
    return { ok: true, text: tr`Undone` };
  }

  #set(id: number, seen: boolean) {
    const { store, replies, follow } = this.#o;
    const last = store.latest(id)?.id ?? id;
    // The message that reported it in the main chat gets its button changed too.
    const told = store.toldBy(last);
    follow(replies.touch(id, { seen }).then(() => (told ? replies.touch(told, {}) : undefined)));
  }
}
