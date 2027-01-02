// Where notices of scheduled tasks go out: card numbers, recipients and the bot are handled in one place, so
// different events do not overwrite each other by sharing note:.
import type { Card } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { PrivateCards } from './private-cards.ts';
import { pauseCard, pausedCard, planDone, titleOf } from './schedule-cards.ts';
import { scheduleBot } from './schedule-place.ts';
import type { Schedule } from './schedule-store.ts';

export type NoticeKind =
  'pause' | 'delete' | 'resume' | 'run' | 'bot' | 'model' | 'writes' | 'missed' | 'limit' | 'alert';

export const needDmCard = (id: number, bot: string | undefined) => `need-dm:${id}:${bot ?? 'first'}`;
export const moveCard = (id: number) => `move:${id}`;
export const joinCard = (id: number) => `join:${id}`;
export const hallCard = (space: string) => `hall:${space}`;
export const noticeCard = (id: number, kind: NoticeKind, seq: number | string) => `sched:${id}:${kind}:${seq}`;

const ownerKey = ({ owner }: Schedule) => `${owner.channel}:${owner.id}`;

export interface ScheduleNotifierOptions {
  cards: PrivateCards;
  botName?: ((bot?: string) => string | undefined) | undefined;
  follow: (p: Promise<unknown>) => void;
}

export class ScheduleNotifier {
  readonly #o: ScheduleNotifierOptions;
  #seq = 0;

  constructor(o: ScheduleNotifierOptions) {
    this.#o = o;
  }

  /**
   * Adds the bot that runs it to the card (when there are several), so the recipient knows which bot's task it is
   * about.
   */
  #context(s: Schedule): string[] {
    const name = this.#o.botName?.(scheduleBot(s));
    return name ? [tr`Bot that runs it: "${name}"`] : [];
  }

  /**
   * A one-time notice to the person who scheduled it: every event has its own card number, so none overwrites another.
   */
  tellOwner(
    s: Schedule,
    kind: NoticeKind,
    what: string,
    lines: string[],
    o: { tone?: Card['tone']; seq?: number | string } = {},
  ) {
    const seq = o.seq ?? `${Date.now()}-${++this.#seq}`;
    const card = planDone(
      noticeCard(s.id, kind, seq),
      tr`The scheduled task "${titleOf(s)}": ${what}`,
      [...this.#context(s), ...lines],
      o.tone ?? 'info',
    );
    this.#o.follow(this.#o.cards.send(card, [ownerKey(s)]));
  }

  /**
   * The card for an automatic pause: if there is an unhandled one, it is refreshed in place instead of sending another
   * and leaving old buttons behind.
   */
  paused(s: Schedule, why: string) {
    const base = pauseCard(s, why);
    const card: Card = { ...base, lines: [...this.#context(s), ...base.lines] };
    const person = ownerKey(s);
    const open = this.#o.cards.of(person).some((c) => c.card.id === pausedCard(s.id));
    this.#o.follow(open ? this.#o.cards.refresh(card) : this.#o.cards.send(card, [person]));
  }

  /**
   * Asks the person who scheduled it to send the new bot a message, after which the change completes by itself; an open
   * reminder is refreshed in place and not sent again.
   */
  async askDm(s: Schedule, bot: string | undefined, botName: string, by: string): Promise<boolean> {
    const card = planDone(
      needDmCard(s.id, bot),
      tr`Send a message to "${botName}"`,
      [
        tr`${by} wants to have the scheduled task "${titleOf(s)}" run by "${botName}" from now on (set in the admin console).`,
        tr`This scheduled task runs in a private chat, so first send any message to "${botName}". The change then completes by itself; the admin does not have to do anything else.`,
      ],
      'waiting',
    );
    if (this.#o.cards.askedSince(card.id, 0)) {
      await this.#o.cards.refresh(card);
      return true;
    }
    return this.#o.cards.send(card, [ownerKey(s)]);
  }

  /** Wraps up the card waiting in the private chat: completed, or withdrawn by the admin. */
  closeNeedDm(s: Schedule, bot: string | undefined, title: string, lines: string[], tone: Card['tone'] = 'done') {
    this.#o.follow(this.#o.cards.replace(planDone(needDmCard(s.id, bot), title, lines, tone)));
  }

  /** If the requester left the team group, reminders about a run that needs them go to the private chat (D-101). */
  runAlert(s: Schedule, runId: number, title: string, lines: string[], about?: Card['about']): Promise<boolean> {
    const card: Card = {
      ...planDone(noticeCard(s.id, 'alert', runId), title, [...this.#context(s), ...lines], 'waiting'),
      ...(about ? { about } : {}),
    };
    return this.#o.cards.send(card, [ownerKey(s)]);
  }
}
