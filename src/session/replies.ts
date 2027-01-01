// Delivers the card of a request to the thread (D-61): its state is in the database, updates go out in order, at a
// limited rate, and not at all if nothing changed.
// After a restart the same card is updated through the ref from the channel. The card's number is the number of the
// request's first turn; redoing after approval and retrying both use it.
// Tasks started by the front are different (D-69): their thread is a conversation of separate messages, so each
// continuation sends a new one and earlier ones stay as they are.
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { Card, ChannelAdapter, HistoryMessage } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { asPast, asText, type PastCard, splitOff, wordsOf } from './past-card.ts';
import { passOn } from './reply-follows.ts';
import { ReplyStore } from './reply-store.ts';
import { newView, type ReplyView, reminder, render } from './reply-view.ts';
import type { SessionStore } from './store.ts';
import { numberOf, RELAYED, SCHEDULE } from './turn-kinds.ts';

/** The shortest time between updates while running; changes of status go out at once. */
const GAP_MS = 1500;

interface Live {
  view: ReplyView;
  ref: string | undefined;
  /** There are changes not sent yet. */
  dirty: boolean;
  /** Send now, without waiting for the interval. */
  urgent: PromiseWithResolvers<void>;
  /** What was sent last, and when. */
  sent?: string;
  sentAt: number;
  sending?: Promise<void>;
  /** The final look of the message that stays in the thread; a new one follows once it is delivered. */
  past: PastCard[];
  /** About to start a new message, but sending has not begun. */
  moving?: boolean;
}

export interface RepliesOptions {
  db: DatabaseSync;
  store: SessionStore;
  channel: ChannelAdapter;
  log: (msg: string, level?: 'warn' | 'info') => void;
  /** This thread is a task started by the front, or one run of a scheduled task. */
  isTask: (threadKey: string) => boolean;
  /**
   * This message is a line in the main chat: for a task the list of tasks is what counts, so it is not something that
   * was said and is an empty string; for a scheduled task it is the conclusion (D-101). Missing for other messages.
   */
  entrySaid: (message: string) => string | undefined;
  /** Buttons added just before sending (acks.ts). */
  dress?: (id: number, v: ReplyView, card: Card) => Card;
  /** It started, stopped, or is waiting for someone. The same state may be reported several times. */
  changed: (id: number) => void;
}

export class Replies {
  readonly #o: RepliesOptions;
  readonly #rows: ReplyStore;
  /** Cards that are changing. Removed once finished and delivered, and read from the database if needed again. */
  readonly #live = new Map<number, Live>();

  constructor(o: RepliesOptions) {
    this.#o = o;
    this.#rows = new ReplyStore(o.db);
  }

  #open(id: number): Live {
    const known = this.#live.get(id);
    if (known) return known;
    const live: Live = { ...this.#rows.load(id), dirty: false, urgent: Promise.withResolvers(), sentAt: 0, past: [] };
    this.#live.set(id, live);
    return live;
  }

  /** The current state, read-only. */
  view = (id: number): Readonly<ReplyView> => (this.#live.get(id) ?? this.#rows.load(id)).view;

  /** Those not settled yet, and whether they are running or waiting for something. */
  unsettled = (): Map<number, boolean> =>
    new Map([...this.#rows.unsettled(), ...[...this.#live.keys()].map((id) => [id, true] as const)]);

  /** Stopped, but still waiting for someone. */
  waiting(): number[] {
    return this.#rows.withWaits().filter((id) => this.view(id).phase === 'ended');
  }

  /** The requests in this thread with questions nobody has answered. */
  asking = (threadKey: string): number[] => this.#rows.asking(threadKey);

  /** Changes the state, then updates the card. soon: a change while running that should be visible at once. */
  update(id: number, change: Partial<ReplyView> | ((v: ReplyView) => void), soon = false) {
    const r = this.#open(id);
    if (typeof change === 'function') change(r.view);
    else Object.assign(r.view, change);
    r.dirty = true;
    if (soon || r.view.phase !== 'working') r.urgent.resolve();
    if (r.view.phase !== 'working') this.#rows.save(id, r, false);
    this.#pump(id, r);
    if (soon || r.view.phase !== 'working') this.#o.changed(id);
  }

  /**
   * It stopped and now continues. In a task's thread a new message starts, taking along waits without a result; in
   * other threads it stays the same card (D-61).
   * ended: the turn that just finished continues right away, so it does not count as stopped in between.
   */
  proceed(id: number, now: string, ended?: (v: ReplyView) => void) {
    const r = this.#open(id);
    ended?.(r.view);
    const turn = this.#o.store.turn(id);
    // An answer given together with questions is a result of its own: continuing on the same card would erase it.
    const separate = turn && (this.#o.isTask(turn.threadKey) || (r.view.asking && r.view.answer));
    // One that was never sent leaves nothing behind.
    if (separate && r.view.phase !== 'working' && !r.view.quiet) {
      const { past, kept } = passOn(r.view);
      r.past.push(asPast(this.#render(id, past)));
      r.view = { ...newView(), ...kept };
    }
    this.update(
      id,
      (v) => {
        Object.assign(v, { phase: 'working', now });
        delete v.asking;
      },
      true,
    );
  }

  /**
   * Still running, and the requester said something in the thread: the old card stops at this moment, and what follows
   * is written on a new one below those words (D-70).
   * The next update sends it. If none was sent yet, or a new one is about to be, it will be at the bottom anyway.
   */
  below(id: number) {
    const r = this.#open(id);
    if (r.moving || r.past.length || (!r.ref && !r.sending)) return;
    r.past.push(splitOff(id, r.view, this.#chat(id)));
    r.moving = true;
  }

  /** How the card looks now, for the web page (D-96): what was spread over several is put together. */
  card = (id: number): Card => this.#render(id, this.view(id) as ReplyView, true);

  /**
   * The front and tasks speak like in a normal chat, without a title bar; in topic groups it is a card with a title.
   */
  #chat(id: number): boolean {
    const turn = this.#o.store.turn(id);
    return !!turn && (!turn.thread.thread || this.#o.isTask(turn.threadKey));
  }

  #render(id: number, v: ReplyView, whole = false): Card {
    const card = render(id, v, this.#chat(id), whole);
    return this.#o.dress?.(id, v, card) ?? card;
  }

  /**
   * A small change after it stopped updates the card along the way: if the platform no longer allows it (too old, for
   * example), let it be instead of sending another one.
   */
  async touch(id: number, change: Partial<ReplyView>) {
    if (this.#live.has(id)) return this.update(id, change);
    const { view, ref } = this.#rows.load(id);
    Object.assign(view, change);
    this.#rows.save(id, { view, ref }, true);
    const thread = this.#o.store.turn(id)?.thread;
    if (!ref || !thread || view.quiet) return;
    await this.#o.channel
      .show(thread, this.#render(id, view), ref)
      .catch((e: Error) => this.#o.log(tr`Cannot update the card reply:${id}: ${e.message}`));
  }

  /** Which request a message in the channel belongs to (ref is the message id, or ends with it). */
  byMessage = (message: string): number | undefined => this.#rows.byMessage(message);

  /**
   * If this message is a bot's card, what it says now: the platform's history only has the skeleton of a card, not the
   * answer. An empty string if there is no result yet.
   */
  said(message: string): string | undefined {
    const id = this.byMessage(message);
    if (id === undefined) return this.#o.entrySaid(message);
    return this.#rows.said(message) ?? wordsOf(this.#render(id, this.view(id)));
  }

  /** The request's answer when it last stopped; if it is running again, the one from the last stop. */
  concluded = (id: number): string | undefined => this.answers(id)[0];

  /** The request's answers each time it stopped, newest first. */
  answers(id: number): string[] {
    const v = this.view(id);
    return [...(v.phase === 'ended' && v.answer ? [v.answer] : []), ...this.#rows.answers(id)];
  }

  #pump(id: number, r: Live) {
    r.sending ??= this.#send(id, r).finally(() => {
      delete r.sending;
      if (r.dirty) this.#pump(id, r);
      else if (r.view.phase !== 'working') this.#live.delete(id);
    });
  }

  /** All changes of this card so far have been delivered. */
  async settled(id: number) {
    for (let r = this.#live.get(id); r?.sending; r = this.#live.get(id)) await r.sending;
  }

  /**
   * Updating a card does not notify anyone. If it took long, one more message notifies the requester when it is done
   * (D-61).
   */
  async remind(id: number, afterMs: number) {
    const { store, channel } = this.#o;
    const first = store.turn(id);
    // For tasks the front started, the front reports the result in the main chat, which notifies them. A scheduled task
    // that went well disturbs nobody; one that needs them notifies right away (D-101).
    if (
      !first ||
      store.includes(id, RELAYED) ||
      numberOf(first, SCHEDULE) !== undefined ||
      Date.now() - first.createdAt < afterMs
    )
      return;
    await this.settled(id);
    const text = reminder(this.view(id));
    if (text) await channel.send(first.thread, text, [`${first.commander.channel}:${first.commander.id}`]);
  }

  /** When the service starts: sends what had been decided last time but was not delivered. */
  resend() {
    for (const id of this.#rows.unshown()) if (this.view(id).phase !== 'working') this.update(id, {});
  }

  /**
   * In the history, a bot's cards are replaced with what they say now, and those without content are left out.
   * What other bots said in the same thread (D-88) is always replaced; its own only with own, which is not needed when
   * continuing the earlier conversation.
   */
  recall(messages: HistoryMessage[], own = true): HistoryMessage[] {
    return messages.flatMap((m) => {
      if (m.fromBrain && !own) return [m];
      const said = this.said(m.id) ?? (m.fromBrain ? m.text : undefined);
      if (said === undefined) return [m];
      return said ? [{ ...m, text: said }] : [];
    });
  }

  get sending(): Promise<void>[] {
    return [...this.#live.values()].flatMap((r) => r.sending ?? []);
  }

  async #send(id: number, r: Live) {
    while (r.dirty) {
      const wait = r.sentAt + GAP_MS - Date.now();
      if (wait > 0) await Promise.race([delay(wait), r.urgent.promise]);
      r.dirty = false;
      r.urgent = Promise.withResolvers();
      for (let p = r.past.shift(); p; p = r.past.shift()) await this.#keep(id, r, p);
      r.moving = false;
      if (r.view.quiet) {
        this.#rows.save(id, r, true);
        continue;
      }
      const card = this.#render(id, r.view);
      const json = JSON.stringify(card);
      const working = card.tone === 'working';
      this.#rows.save(id, r, false);
      if (json !== r.sent) {
        try {
          r.ref = await this.#show(id, card, r.ref);
          r.sent = json;
        } catch (e) {
          this.#o.log(tr`Cannot send the card ${card.id}: ${(e as Error).message}`);
          // Losing an update while running does not matter, more will follow.
          if (working) continue;
        } finally {
          r.sentAt = Date.now();
        }
      }
      if (!r.dirty) this.#rows.save(id, r, !working);
    }
  }

  /** This one stays in the thread; record what it said, and the next update starts a new one. */
  async #keep(id: number, r: Live, { card, said, halfway }: PastCard) {
    try {
      const ref = await this.#show(id, card, r.ref, halfway);
      if (ref) this.#rows.keep(ref, id, said);
    } catch (e) {
      this.#o.log(tr`Cannot send the card ${card.id}: ${(e as Error).message}`);
    }
    r.ref = undefined;
    delete r.sent;
  }

  /**
   * If the old card cannot be updated, sends it again as a new one; if no card can be sent, sends an ordinary message.
   * optional: may be lost, so it is not sent again.
   */
  async #show(id: number, card: Card, ref?: string, optional = card.tone === 'working'): Promise<string | undefined> {
    const { store, channel, log } = this.#o;
    const thread = store.turn(id)?.thread;
    if (!thread) return ref;
    const show = (r?: string) => channel.show(thread, card, r);
    if (optional) return show(ref);
    try {
      return await show(ref);
    } catch (e) {
      log(tr`Updating the card ${card.id} failed; sending a new one: ${(e as Error).message}`, 'warn');
    }
    try {
      return await show();
    } catch (e) {
      log(tr`The card ${card.id} cannot be sent; sending text instead: ${(e as Error).message}`, 'warn');
    }
    await channel.send(thread, asText(card));
    return undefined;
  }
}
