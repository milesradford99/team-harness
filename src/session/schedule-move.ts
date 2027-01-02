// What admins click in the admin console (D-101): move a scheduled task's results to the team group or back to
// the original chat, pause it, delete it.
// The console only records a request and the service carries it out: it has to add people to the group and post an
// explanation, and for someone else's private chat it asks for their consent first. If it fails, the reason and status
// stay on the request.
import type {
  AccessDesk,
  Card,
  CardClick,
  CardFeedback,
  ChannelAdapter,
  Identity,
  SpaceInfo,
  ThreadRef,
} from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { PrivateCards } from './private-cards.ts';
import { sameOne } from './running.ts';
import { cardOf, planDone, titleOf } from './schedule-cards.ts';
import { joinCard, moveCard, type ScheduleNotifier } from './schedule-notify.ts';
import { scheduleBot, scheduleDest } from './schedule-place.ts';
import { type Room, type ScheduleRooms, stays, Trouble } from './schedule-rooms.ts';
import type { ScheduleSetup } from './schedule-setup.ts';
import { onlyOwner, type Schedule, type ScheduleStore } from './schedule-store.ts';
import type { Wish } from './schedule-wishes.ts';
import type { Schedules } from './schedules.ts';

export interface ScheduleMovesOptions {
  store: ScheduleStore;
  schedules: Schedules;
  desk: AccessDesk;
  group: (thread: ThreadRef) => string;
  channel: ChannelAdapter;
  cards: PrivateCards;
  notifier: ScheduleNotifier;
  rooms: ScheduleRooms;
  setup: ScheduleSetup;
  /** Whether they can use the bot in this chat now (TopicAccess.allowed). */
  allowed: (thread: ThreadRef, who: Identity) => Promise<boolean>;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

const ownerKey = ({ owner }: Schedule) => `${owner.channel}:${owner.id}`;

export class ScheduleMoves {
  readonly #o: ScheduleMovesOptions;
  readonly #moving = new Set<number>();

  constructor(o: ScheduleMovesOptions) {
    this.#o = o;
  }

  async handle(w: Wish) {
    const { store, schedules, setup } = this.#o;
    const s = store.get(w.scheduleId);
    if (!s || s.state === 'deleted') return store.granted(w.scheduleId);
    if (w.state === 'cancelling') return this.#cancel(s, w);
    if (w.state === 'failed') return;
    if (w.state === 'waiting') {
      if (w.what === 'bot') return setup.handle(s, w);
      return;
    }
    const no = ['move', 'bot', 'model'].includes(w.what) && onlyOwner(s);
    if (no) return store.hold(s.id, w.what, no);
    if (w.what === 'move') return this.#move(s, w, false);
    if (w.what === 'run' || w.what === 'bot' || w.what === 'model') return setup.handle(s, w);
    if (w.what === 'back') return this.#back(s, w);
    store.granted(s.id, w.what);
    if (w.what === 'delete') {
      schedules.remove(s);
      return this.#o.notifier.tellOwner(s, 'delete', tr`Deleted`, [tr`${w.by} deleted it in the admin console.`]);
    }
    if (s.state !== 'active' && s.state !== 'asking') return;
    const why = tr`${w.by} paused it in the admin console.`;
    store.set(s.id, { state: 'paused', nextAt: undefined, runFirst: undefined, why, byAdmin: true });
    this.#o.notifier.tellOwner(s, 'pause', tr`Paused`, [
      tr`${why} You can resume it here, in the chat it runs in or on the task page, or contact an admin.`,
    ]);
  }

  #cancel(s: Schedule, w: Wish) {
    const { store, cards, setup, follow } = this.#o;
    if (w.what === 'move') {
      const card = planDone(
        moveCard(s.id),
        tr`Moving the scheduled task "${titleOf(s)}": withdrawn`,
        [tr`The admin withdrew this request.`],
        'info',
      );
      follow(cards.replace(card));
    } else if (w.what === 'bot') {
      setup.cancel(s, w);
    }
    store.granted(s.id, w.what);
  }

  /** A click on a card asking for consent or offering to join the team group; returns undefined for other cards. */
  press({ card, button, by }: Pick<CardClick, 'card' | 'button' | 'by'>): CardFeedback | undefined {
    const { store, follow } = this.#o;
    const c = cardOf(card);
    if (c?.kind !== 'move' && c?.kind !== 'join') return undefined;
    const s = store.get(c.id);
    if (!s || s.state === 'deleted') return { ok: false, text: tr`This scheduled task has been deleted` };
    if (c.kind === 'join') {
      if (!s.movedTo) return { ok: false, text: tr`This scheduled task has been moved back to the original chat` };
      // This card is only sent in groups; one scheduled in a private chat has none, so numbers cannot be tried out.
      if (s.home.private) return { ok: false, text: tr`This card is no longer valid` };
      follow(this.#join(s, s.movedTo, by));
      return { ok: true, text: tr`Adding you to the group` };
    }
    if (!sameOne(s.owner, by)) return { ok: false, text: tr`Only ${s.owner.name} can decide this` };
    const wish = store.wishes().find((w) => w.scheduleId === s.id && w.what === 'move' && w.state === 'waiting');
    if (!wish || this.#moving.has(s.id)) return { ok: false, text: tr`This request is no longer valid` };
    const yes = button === 'yes';
    if (yes) {
      this.#moving.add(s.id);
      follow(this.#move(s, wish, true).finally(() => this.#moving.delete(s.id)));
    } else store.hold(s.id, 'move', tr`${by.name} rejected the move`);
    const text = yes ? tr`Agreed` : tr`Rejected`;
    const done = planDone(card, tr`Moving the scheduled task "${titleOf(s)}": ${text}`, [], yes ? 'done' : 'info');
    if (!yes) follow(this.#o.cards.replace(done));
    return { ok: true, text, card: done };
  }

  async #move(s: Schedule, w: Wish, agreed: boolean) {
    const { store, schedules, rooms, cards, follow, log } = this.#o;
    try {
      stays(s);
      const space = w.target ?? store.hall();
      if (!space) throw new Trouble(tr`No team group has been chosen yet`);
      const hall = await this.#check(s, space);
      if (s.home.private && !agreed && !schedules.isAdmin(s.owner)) return this.#ask(s, hall.info, w.by);
      const inside = hall.info.members.some((m) => sameOne(m, s.owner));
      await rooms.bring(hall, inside ? [] : [s.owner], w.allowEnable ?? true);
      const updated = store.set(s.id, { movedTo: space });
      store.granted(s.id, 'move');
      if (s.home.private) {
        const lines = [tr`The results of every future run are posted to "${hall.info.name}".`];
        const done = planDone(moveCard(s.id), tr`The scheduled task "${titleOf(updated)}" was moved`, lines, 'done');
        // Asking for consent and saying it was moved belong to one process and stay on the same card, from the same bot
        // in the same private chat.
        follow(agreed ? cards.replace(done) : cards.send(done, [ownerKey(updated)]));
      } else {
        await this.#announce(updated, hall.info).catch((e: Error) =>
          log(tr`Cannot announce that the scheduled task ${s.id} was moved: ${e.message}`),
        );
      }
    } catch (e) {
      store.hold(s.id, 'move', (e as Error).message);
      if (agreed) {
        const fail = planDone(
          moveCard(s.id),
          tr`Moving the scheduled task "${titleOf(s)}" failed`,
          [(e as Error).message],
          'failed',
        );
        follow(cards.replace(fail));
      }
      if (!(e instanceof Trouble)) log(tr`Cannot move the scheduled task ${s.id}: ${(e as Error).message}`);
    }
  }

  /** Whether people who should not see it would (INV-04). */
  async #check(s: Schedule, space: string): Promise<Room> {
    const { desk, group, rooms } = this.#o;
    if (s.home.space === space && !s.movedTo)
      throw new Trouble(tr`This scheduled task was scheduled in the team group itself and need not be moved`);
    if (s.movedTo === space) throw new Trouble(tr`This scheduled task is already in that team group`);
    const only = tr`sensitive resources, or use tools limited to certain groups`;
    if (desk.exclusive(group(s.home)))
      throw new Trouble(tr`The original chat can read ${only}, so its results cannot be posted to a team group`);
    const key = group({ space, thread: '' });
    if (desk.exclusive(key)) throw new Trouble(tr`The team group can read ${only}. Choose another group`);
    return rooms.check(space, tr`the team group`, s.owner, scheduleBot(s));
  }

  #ask(s: Schedule, info: SpaceInfo, by: string) {
    const { store, cards, follow } = this.#o;
    const botName = this.#o.channel.botName?.(scheduleBot(s));
    const card: Card = {
      ...{ id: moveCard(s.id), tone: 'waiting', title: tr`Move the scheduled task "${titleOf(s)}" to "${info.name}"?` },
      lines: [
        ...(botName ? [tr`Bot that runs it: "${botName}"`] : []),
        tr`Requested by: ${by}`,
        tr`You scheduled this in a private chat. If you agree, the results of every future run are posted to that group, where all members can see them.`,
        tr`The task keeps using your access and you still manage it. ${info.members.length ? tr`The group has ${info.members.length} ${plural(info.members.length, 'member')} now.` : ''}`,
      ],
      panels: [],
      buttons: [
        { label: tr`Agree`, value: 'yes', style: 'primary' },
        { label: tr`Reject`, value: 'no' },
      ],
    };
    store.hold(s.id, 'move', tr`Waiting for ${s.owner.name} to agree`, true);
    const send = async () => {
      const open = cards.of(ownerKey(s)).some((c) => c.card.id === card.id);
      if (open) return cards.refresh(card);
      if (!(await cards.send(card, [ownerKey(s)])))
        store.hold(s.id, 'move', tr`Cannot reach ${s.owner.name}; talk to them directly`);
    };
    follow(send());
  }

  /** Explains in the original group where the results went; others there can join with one click. */
  async #announce(s: Schedule, info: SpaceInfo) {
    const { channel } = this.#o;
    const bot = scheduleBot(s);
    const lines = [tr`The results of every future run are posted to "${info.name}".`];
    const card = planDone(joinCard(s.id), tr`The scheduled task "${titleOf(s)}" has been moved`, lines, 'info');
    const join = !s.home.private && channel.invite;
    await channel.show(
      { space: s.home.space, thread: '', ...(bot ? { bot } : {}) },
      { ...card, ...(join ? { buttons: [{ label: tr`Join the group`, value: 'join', style: 'primary' }] } : {}) },
    );
  }

  async #back(s: Schedule, w: Wish) {
    const { store, rooms, setup, channel, log } = this.#o;
    if (!s.movedTo) return store.granted(s.id, 'back');
    try {
      stays(s);
      const bot = scheduleBot(s);
      let dm = s.dm;
      if (s.home.private) {
        dm = await setup.resolvePrivate(s, bot);
      } else {
        const room = await rooms.check(s.home.space, tr`the original group`, s.owner, bot);
        await rooms.bring(room, [], w.allowEnable ?? true);
      }
      const updated = store.set(s.id, { movedTo: undefined, ...(dm ? { dm } : {}) });
      store.granted(s.id, 'back');
      const text = tr`The scheduled task "${titleOf(updated)}" was moved back. The results of every future run are posted here.`;
      await channel.send(scheduleDest(updated), text);
    } catch (e) {
      store.hold(s.id, 'back', (e as Error).message);
      if (!(e instanceof Trouble)) log(tr`Cannot move the scheduled task ${s.id} back: ${(e as Error).message}`);
    }
  }

  /**
   * Only people who can use the bot in the original chat: someone who left, or who was forwarded the card, must not get
   * into the team group through it.
   */
  async #join(s: Schedule, space: string, who: Identity) {
    const person = `${who.channel}:${who.id}`;
    const bot = scheduleBot(s);
    try {
      if (!(await this.#o.allowed({ space: s.home.space, thread: '' }, who)))
        throw new Error(tr`Only members of the original chat can join`);
      await this.#o.channel.invite?.(space, { people: [person], bots: [] }, bot);
    } catch (e) {
      this.#o.log(tr`Cannot add ${person} to the team group: ${(e as Error).message}`);
      const card = planDone(
        `join-fail:${s.id}:${Date.now()}`,
        tr`You could not be added to the group`,
        [(e as Error).message, tr`Ask an admin to add you by hand.`],
        'info',
      );
      await this.#o.cards.send(card, [person]);
    }
  }
}
