// Tasks that need the person themselves (D-96), worked out from the records every time: in a thread only the last thing
// they asked for counts. Actions go to the entry for card clicks and messages, which decides who may do what.
import type {
  AccessDesk,
  Card,
  CardFeedback,
  ChangeState,
  ChangeWatcher,
  ChannelAdapter,
  ChannelHandlers,
  Identity,
  Inbox,
  InboxDetail,
  InboxItem,
  InboxOp,
  InboxRoom,
  ThreadRef,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import { type Acks, SEEN, smooth } from './acks.ts';
import { allowedIn, type Can } from './inbox-allowed.ts';
import { InboxChanges, type InboxChangesOptions } from './inbox-changes.ts';
import { cardDetail, cardItem, kindOf, lineOf, ownButtons, titleOf } from './inbox-kinds.ts';
import { InboxSchedules } from './inbox-schedules.ts';
import type { Ask, InboxStore } from './inbox-store.ts';
import type { PrivateCards } from './private-cards.ts';
import { isHowTo } from './questions.ts';
import type { Replies } from './replies.ts';
import { titleOf as scheduleTitle } from './schedule-cards.ts';
import { scheduleDest } from './schedule-place.ts';
import type { Scheduling } from './scheduling.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskStore } from './task-store.ts';

/** How many days settled ones are kept; older ones are in the chat. */
const DONE_MS = 7 * 24 * 3600_000;
const MAX_WORDS = 20;
/** How many a search returns: checking groups and pull requests for more would take long. The page asks for more keywords. */
const MAX_FOUND = 50;
/** These cannot be put off. */
const FIXED = new Set<InboxItem['kind']>(['done', 'scheduled', 'resting']);
const NONE = { lines: [], panels: [], buttons: [] };

interface InboxDeps {
  store: SessionStore;
  marks: InboxStore;
  tasks: TaskStore;
  scheduling: Pick<Scheduling, 'store' | 'schedules'>;
  desk: AccessDesk;
  replies: Replies;
  cards: PrivateCards;
  access: TopicAccess;
  acks: Acks;
  changes: InboxChanges;
  channel: ChannelAdapter;
  placeOf: (thread: ThreadRef) => string;
  handlers: ChannelHandlers;
}

const no = (text: string): CardFeedback => ({ ok: false, text });
const keyOf = (who: Identity) => `${who.channel}:${who.id}`;
/** Ones that can no longer be changed, or not by them. */
const GONE = no(tr`This task has changed. Refresh and try again`);

class TaskInbox implements Inbox {
  readonly #o: InboxDeps;
  readonly #can: Can;
  readonly #schedules: InboxSchedules;

  constructor(o: InboxDeps) {
    this.#o = o;
    const { desk, scheduling, access, placeOf } = o;
    this.#can = allowedIn(access);
    this.#schedules = new InboxSchedules({ ...scheduling, desk, group: access.group, placeOf, can: this.#can });
  }

  async list(who: Identity) {
    const later = this.#o.marks.later(keyOf(who));
    const [mine, planned] = await Promise.all([
      Promise.all(this.#current(who).map((a) => this.#item(who, a))),
      this.#schedules.list(who),
    ]);
    const recent = (i: InboxItem) => i.kind !== 'done' || i.pinned || Date.now() - i.at < DONE_MS;
    const shown = this.#schedules.latest(mine.flatMap((i) => i ?? [])).filter(recent);
    const items = [...this.#cards(who), ...planned.flatMap((i) => i ?? []), ...shown].map((i) => {
      const put = later.get(i.id);
      const off = put && put.basis === i.basis && (!put.until || put.until > Date.now()) && !FIXED.has(i.kind);
      return off ? { ...i, kind: 'later' as const, from: i.kind, until: put.until } : i;
    });
    return { items, hidden: [...mine, ...planned].filter((i) => i === undefined).length };
  }

  async search(who: Identity, text: string): Promise<InboxItem[]> {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const found: InboxItem[] = [];
    for (const a of this.#current(who)) {
      if (!words.every((w) => this.#textOf(a).includes(w))) continue;
      const item = await this.#item(who, a);
      if (item) found.push(item);
      if (found.length === MAX_FOUND) break;
    }
    return found;
  }

  /**
   * What the search looks at. For groups that can read sensitive repositories, only the name and the group (INV-04).
   */
  #textOf(a: Ask): string {
    const { store, replies, access, placeOf } = this.#o;
    const first = store.turn(a.replyId) as Turn;
    const said = access.sensitive(first) ? [] : [first.prompt, replies.concluded(a.replyId)];
    return [this.#nameOf(a.threadKey), placeOf(first.thread), ...said].join('\n').toLowerCase();
  }

  /** Tasks started by the front and runs of scheduled tasks have names. */
  #nameOf(threadKey: string): string | undefined {
    const s = this.#schedules.of(threadKey);
    return s ? scheduleTitle(s) : this.#o.tasks.at(threadKey)?.title;
  }

  async rooms(who: Identity): Promise<InboxRoom[]> {
    const { marks, channel, placeOf } = this.#o;
    const all = marks.mains(who).map(async (thread) => {
      if (!(await this.#can(who, thread))) return [];
      const bot = channel.botName?.(thread.bot);
      return [{ thread, name: [placeOf(thread), bot].filter(Boolean).join(' · ') }];
    });
    return (await Promise.all(all)).flat();
  }

  async open(who: Identity, id: string): Promise<InboxDetail | undefined> {
    const card = this.#o.cards.of(keyOf(who)).find((c) => `card:${c.card.id}` === id);
    if (card) return cardDetail(this.#cardItem(card), card.card);
    const s = this.#schedules.mine(who, id);
    if (s) {
      const asked = new Set(this.#current(who).map((a) => a.replyId));
      const detail = await this.#schedules.open(who, s, asked);
      return detail && { ...detail, open: !detail.guarded && (await this.#talks(who, scheduleDest(s))) };
    }
    const ask = this.#mine(who, id);
    const item = ask && (await this.#item(who, ask));
    if (!item) return undefined;
    if (item.guarded) return { ...item, ...NONE, buttons: item.buttons, words: [], answer: '', open: false };
    const { store, replies } = this.#o;
    const { title, lines, panels, form, link } = replies.card(ask.replyId);
    const words = store.words(ask.threadKey, MAX_WORDS).map((t) => ({
      ...{ name: t.commander.name, text: t.prompt || tr`(attachment)` },
      own: keyOf(t.commander) === keyOf(who),
    }));
    return {
      ...{ ...item, words, open: true },
      lines: lines.filter((l) => !isHowTo(l, title)),
      answer: replies.concluded(ask.replyId) ?? '',
      panels: panels.map(({ title, lines }) => ({ title, lines })),
      ...{ ...(link && { change: link }), ...(form && { form }) },
    };
  }

  /**
   * Whether it can be changed by saying so: in a private chat with the bot, or a group where they have spoken to the
   * bot in the main chat; the front there drafts the change.
   */
  #talks = async (who: Identity, home: ThreadRef): Promise<boolean> =>
    !!home.private || (await this.rooms(who)).some(({ thread: t }) => t.space === home.space && t.bot === home.bot);

  async press(who: Identity, id: string, button: string, { op, basis, ...chosen }: InboxOp): Promise<CardFeedback> {
    const { marks, acks, handlers } = this.#o;
    const item = await this.open(who, id);
    if (!item) return GONE;
    if (button === 'now') {
      marks.bringBack(keyOf(who), id);
      return { ok: true, text: tr`Moved back to the to-do list` };
    }
    if (button === 'pin' || button === 'unpin') {
      const key = this.#mine(who, id)?.threadKey;
      if (!key) return GONE;
      marks.pin(keyOf(who), key, button === 'pin');
      return { ok: true, text: button === 'pin' ? tr`Pinned` : tr`Unpinned` };
    }
    // They were still looking at the previous result, so the new one must not count as seen.
    if (item.basis !== basis) return GONE;
    const until = /^later:(\d{1,15})$/.exec(button)?.[1];
    if (until) {
      marks.putOff(keyOf(who), id, { basis, until: Number(until) });
      return { ok: true, text: tr`Put off` };
    }
    const planned = this.#schedules.mine(who, id);
    if (planned)
      return item.buttons.some((b) => b.value === button) ? this.#schedules.press(who, planned, button) : GONE;
    const reply = Number(/^reply:(\d+)$/.exec(id)?.[1]);
    if (reply && button === SEEN) return acks.press(reply, who);
    if (reply && button === 'unseen') return acks.undo(reply, who);
    if (![...item.buttons, item.form?.submit].some((b) => b?.value === button)) return GONE;
    const card = reply ? id : id.slice('card:'.length);
    const { ok, text } = handlers.click({ id: op, thread: undefined, card, button, by: who, ...chosen });
    return { ok, text };
  }

  async say(who: Identity, id: string, text: string, op: string): Promise<CardFeedback> {
    const s = this.#schedules.mine(who, id);
    if (s) {
      if (!(await this.open(who, id))?.open) return GONE;
      return this.#speak(
        who,
        scheduleDest(s),
        tr`Change the scheduled task #${s.id} "${scheduleTitle(s)}": ${text}`,
        op,
      );
    }
    const ask = this.#mine(who, id);
    const turn = ask && this.#o.store.turn(ask.replyId);
    const item = await this.open(who, id);
    return turn && item?.open ? this.#speak(who, turn.thread, text, op) : GONE;
  }

  async ask(who: Identity, room: ThreadRef, text: string, op: string): Promise<CardFeedback> {
    const same = (t: ThreadRef) => t.space === room.space && t.bot === room.bot;
    const thread = room.private ? room : (await this.rooms(who)).find((r) => same(r.thread))?.thread;
    if (!thread || !(await this.#can(who, thread)))
      return no(tr`You cannot use the bot here right now. See the chat for the reason`);
    return this.#speak(who, thread, text, op);
  }

  /**
   * Post it in the chat first, then hand it to the session layer: if posting fails, nothing is done; there must be no
   * command that others cannot see.
   */
  async #speak(who: Identity, thread: ThreadRef, text: string, op: string): Promise<CardFeedback> {
    const { channel, handlers } = this.#o;
    try {
      await channel.send(thread, tr`${who.name} sent from the task page: ${text}`);
    } catch (e) {
      return no(tr`Cannot post to the chat: ${(e as Error).message}`);
    }
    handlers.message({ id: op, thread, sender: who, text, mentionsBrain: true });
    return { ok: true, text: tr`Sent` };
  }

  /**
   * The last thing they asked for in each thread. Turns that only handled messages from other tasks have nothing for
   * them to read and do not count.
   */
  #current(who: Identity): Ask[] {
    const { store, replies, marks } = this.#o;
    const last = new Map<string, Ask>();
    for (const a of marks.asks(who)) {
      if (last.has(a.threadKey)) continue;
      const v = replies.view(a.replyId);
      // A scheduled task with nothing to say yet (nothing new, or still running) is found under "Scheduled tasks"; one
      // with a result is listed.
      const idle = v.phase === 'ended' && smooth(v) && store.unasked(a.replyId);
      if (this.#schedules.of(a.threadKey) ? v.quiet : idle) continue;
      last.set(a.threadKey, a);
    }
    return [...last.values()];
  }

  #mine = (who: Identity, id: string) => this.#current(who).find((a) => `reply:${a.replyId}` === id);

  async #item(who: Identity, a: Ask): Promise<InboxItem | undefined> {
    const { store, replies, channel, changes, marks, access, placeOf } = this.#o;
    const first = store.turn(a.replyId) as Turn;
    if (!(await this.#can(who, first.thread))) return undefined;
    const v = replies.view(a.replyId);
    const card: Card = replies.card(a.replyId);
    const url = v.phase === 'ended' && v.ending.how === 'ok' ? card.link?.url : undefined;
    const began = store.first(a.threadKey)?.createdAt ?? first.createdAt;
    const change: ChangeState | undefined = url ? await changes.look(url, first.thread, began) : undefined;
    const real = kindOf(v, change?.state);
    const old = v.phase === 'ended' && marks.old(a.basis) && real !== 'colleague' && real !== 'watching';
    const kind = old ? 'done' : real;
    const task = this.#nameOf(a.threadKey);
    const link = channel.link(first.thread);
    const guarded = access.sensitive(first);
    return {
      ...{ id: `reply:${a.replyId}`, kind, at: a.at, basis: a.basis, place: placeOf(first.thread) },
      title: task ?? (guarded ? tr`Task in a sensitive group` : titleOf(first.prompt)),
      line: guarded ? tr`View this in the chat.` : lineOf(v, card, change),
      buttons: guarded ? [] : ownButtons(card),
      ...(link ? { link } : {}),
      ...(guarded ? { guarded } : {}),
      ...(marks.pins(keyOf(who)).has(a.threadKey) ? { pinned: true as const } : {}),
      ...(v.again && kind === 'result' ? { again: true as const } : {}),
    };
  }

  #cardItem = ({ card, sentAt }: { card: Card; sentAt: number }): InboxItem => {
    const link = card.about && this.#o.channel.link(card.about);
    return { ...cardItem(card, sentAt), ...(link ? { link } : {}) };
  };

  #cards = (who: Identity): InboxItem[] => {
    const all = this.#o.cards.of(keyOf(who)).filter((c) => !this.#schedules.covers(c.card.id));
    return all.map(this.#cardItem);
  };
}

export interface InboxSetup extends Omit<InboxDeps, 'changes' | 'placeOf'> {
  watcher: ChangeWatcher;
}

export function createInbox({ desk, watcher, ...o }: InboxSetup): Inbox {
  const canRead: InboxChangesOptions['canRead'] = (t, ref) => desk.canRead(o.access.group(t), ref, t.bot);
  return new TaskInbox({
    ...{ ...o, desk },
    changes: new InboxChanges({ watcher, canRead }),
    placeOf: (thread) => desk.placeOf(o.access.group(thread)),
  });
}
