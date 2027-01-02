// Permissions as they reach a thread (D-53, D-54, D-60, D-61): whether the group may be used, who to ask when access is
// missing, starting a new turn to redo the work after approval, and picking up an answer once the group is enabled.
// Who has access and who may approve is decided by policy; this file only knows when to ask, on which card, and in
// whose private chat.
import type {
  AccessDesk,
  CardFeedback,
  ChannelAdapter,
  ComputerDesk,
  Identity,
  InboundMessage,
  ResourceRef,
  ThreadRef,
  Ticket,
  TicketNotice,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Bots } from './bots.ts';
import { WAIT_DAYS, WAIT_MS } from './expiry.ts';
import { groupOf, withOrigin } from './origin.ts';
import type { PrivateCards } from './private-cards.ts';
import type { Replies } from './replies.ts';
import { choosing, end, waitFor, withButtons } from './reply-view.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import type { SessionStore, Turn } from './store.ts';
import { REDO, RETRY, unattended } from './turn-kinds.ts';

export interface TopicAccessOptions {
  desk: AccessDesk;
  channel: ChannelAdapter;
  store: SessionStore;
  bots: Bots;
  replies: Replies;
  cards: PrivateCards;
  /** Whether the requester's computer can be used right now, when a task needs it (D-85). */
  computers: { check(turn: Turn): ReturnType<ComputerDesk['check']> };
  /**
   * Runs of scheduled tasks (D-101): who is checked, what happens when it is not allowed, and the access granted to the
   * run all differ from an ordinary turn.
   */
  runs: Pick<ScheduleRuns, 'home' | 'refused' | 'job'>;
  /** A new turn was queued in this thread. */
  kick: (threadKey: string) => void;
  /** Done in the background, so the channel's callback is not held up. */
  follow: (p: Promise<unknown>) => void;
  /** This request has an outcome: notify the requester if they should be told. */
  remind: (replyId: number) => Promise<void>;
  log: (msg: string) => void;
}

/** left: a turn that continues by itself, and the requester is no longer in the group; away: see ComputerDesk.check. */
type Blocked = Extract<ReturnType<AccessDesk['room']>, { ok: false }> & { left?: true; away?: true };

/** A queued or waiting task whose bot is gone when its turn comes: it must not go to another bot (INV-19). */
const GONE = tr`This bot has been deleted or paused, so the task was not run`;
const DAY_MS = 24 * 3600_000;
const keyOf = (r: ResourceRef) => `${r.system}/${r.name}`;
const line = (t: Ticket) =>
  t.action
    ? `${t.commander.name} runs ${t.action.name} (${t.action.params.map((p) => `${p.name}=${JSON.stringify(p.value)}`).join('; ') || 'no parameters'})`
    : `${t.commander.name} writes to ${keyOf(t.ref)} (request: ${t.request})`;

export class TopicAccess {
  readonly #o: TopicAccessOptions;

  constructor(o: TopicAccessOptions) {
    this.#o = o;
  }

  group = (t: ThreadRef) => groupOf(this.#o.channel.name, t);

  /**
   * Returns the reason if this group may not use the service now (INV-04). Checked before every turn, so people from
   * outside the company who are added later are caught too.
   */
  async #blocked(thread: ThreadRef, who: Identity, alone = false): Promise<Blocked | undefined> {
    const { channel, desk } = this.#o;
    const { bot } = thread;
    if (thread.private) {
      const r = await desk.privateRoom(this.group(thread), who, (space) => channel.space(space, bot), bot);
      return r.ok ? undefined : r;
    }
    const space = await channel.space(thread.space, bot).catch(() => undefined);
    const r = desk.room(this.group(thread), space, who, bot);
    if (!r.ok) return r;
    // In a turn nobody started, the requester must still be in the group. If the member list cannot be read, the turn
    // goes ahead: whether the group may be used was already checked above.
    const members = space?.members ?? [];
    if (!alone || !members.length || members.some((m) => m.channel === who.channel && m.id === who.id))
      return undefined;
    return { ok: false, left: true, reason: tr`${who.name} is no longer in this group, so the task was not continued` };
  }

  /**
   * Whether they may still see tasks from here and reply to them outside the chat: the group may be used and they are
   * still in it (D-96).
   */
  allowed = async (thread: ThreadRef, who: Identity): Promise<boolean> => !(await this.#blocked(thread, who, true));

  /** Why this chat may not be used now. */
  refusal = async (thread: ThreadRef, who: Identity) => (await this.#blocked(thread, who))?.reason;

  /**
   * Whether this turn may run here. For a scheduled task that was moved, the requester must still be in the original
   * chat; they do not have to be in the team group (D-101).
   */
  async #standing(turn: Turn): Promise<Blocked | undefined> {
    const home = this.#o.runs.home(turn);
    if (!home) return this.#blocked(turn.thread, turn.commander, unattended(turn));
    return (await this.#blocked(home, turn.commander, true)) ?? this.#blocked(turn.thread, turn.commander);
  }

  /** Commands answered without a turn (/scope, /notes): if the group may not be used, explains why and returns true. */
  async refused(thread: ThreadRef, who: Identity, said: string): Promise<boolean> {
    const r = await this.#blocked(thread, who);
    if (!r) return false;
    await this.#o.channel.send(thread, r.reason);
    if (r.notice) await this.#ask(r.notice, thread, said);
    return true;
  }

  /**
   * Checks the group before every turn: if it may not be used, writes the reason on the card and returns true.
   * If it only has not been enabled yet, the turn is put on hold and the admins get a private message; it continues
   * once they enable the group.
   */
  async hold(turn: Turn): Promise<boolean> {
    const { store, replies, bots, computers, runs } = this.#o;
    if (!bots.serves(turn.thread)) {
      runs.refused(turn, GONE);
      store.setStatus(turn.id, 'rejected', GONE);
      replies.update(turn.replyId, { phase: 'refused', facts: [GONE] });
      return true;
    }
    const r: Blocked | { ok: true } = (await this.#standing(turn)) ?? computers.check(turn);
    if (r.ok) return false;
    // The computer was only disconnected just now: this run failed, but the scheduled task itself is fine (D-134).
    const away = r.away && !!runs.job(turn);
    if (!away && runs.refused(turn, r.reason)) {
      store.setStatus(turn.id, 'rejected', r.reason);
      replies.update(turn.replyId, { phase: 'refused', facts: [r.reason] });
      return true;
    }
    const { notice } = r;
    if (r.left || away) {
      store.setStatus(turn.id, 'failed', r.reason);
      replies.update(turn.replyId, (v) => end(v, { how: 'failed', said: r.reason }, 0));
      return true;
    }
    store.setStatus(turn.id, notice ? 'held' : 'rejected', r.reason);
    if (!notice) {
      replies.update(turn.replyId, { phase: 'refused', facts: [r.reason] });
      return true;
    }
    replies.update(turn.replyId, { phase: 'held', waits: [waitFor(notice)] });
    if (!(await this.#ask(notice, turn.thread, this.#said(turn)))) this.#askHere(turn.replyId, notice);
    return true;
  }

  /**
   * Questions about access ("who can edit xx", `/scope`, `/why`) are answered right away, without queueing or the
   * agent; returns false if it is not such a question.
   */
  answer({ thread, text, sender }: InboundMessage): boolean {
    const { desk, channel, follow } = this.#o;
    const reply = desk.query(text, this.group(thread), thread.bot);
    if (reply === undefined) return false;
    const say = async () => {
      if (await this.refused(thread, sender, text)) return;
      await (typeof reply === 'string' ? channel.send(thread, reply) : channel.show(thread, reply));
    };
    follow(say());
    return true;
  }

  /**
   * Held up by an approval: the card of this request says who it is waiting for, and those who can approve get a
   * private message.
   */
  announce(t: Ticket, notice: TicketNotice, turnId: number) {
    const { store, replies } = this.#o;
    const turn = store.turn(turnId);
    if (!turn) return;
    if (store.turn(t.turnId)?.replyId !== turn.replyId) {
      // An earlier request is already waiting for the same thing: no second request is opened; work continues on that
      // card once it is approved.
      const same = tr`${notice.title}. An earlier task already asked for this; it continues on its own card once approved.`;
      replies.update(turn.replyId, (v) => {
        if (!v.facts.includes(same)) v.facts.push(same);
      });
      return;
    }
    if (replies.view(turn.replyId).waits.some((w) => w.id === t.id)) return;
    const asked = { ...waitFor(notice), at: Date.parse(t.createdAt), asked: notice.card.title };
    replies.update(turn.replyId, (v) => v.waits.push(asked), true);
    const ask = async () => {
      if (!(await this.#ask(notice, turn.thread, this.#said(turn)))) this.#askHere(turn.replyId, notice);
    };
    this.#o.follow(ask());
  }

  /**
   * Sends a private message to everyone who can handle it. Returns whether at least one person got it; anyone asked
   * within the last day is not asked again.
   */
  async #ask(notice: TicketNotice, thread: ThreadRef, said: string): Promise<boolean> {
    const { cards } = this.#o;
    if (cards.askedSince(notice.card.id, Date.now() - DAY_MS)) return true;
    return cards.send({ ...withOrigin(this.#o, notice.card, thread, said), about: thread }, notice.people);
  }

  /** The requester's own words: for a turn that starts by itself after an approval, those of the first turn. */
  #said = (turn: Turn): string => this.#o.store.turn(turn.replyId)?.prompt ?? turn.prompt;

  /** No private message arrived: put the buttons on the card in the thread and mention them there. */
  #askHere(replyId: number, notice: TicketNotice) {
    const { store, replies, channel, follow } = this.#o;
    const { id } = notice.card;
    replies.update(replyId, (v) => {
      v.waits = v.waits.map((w) => (w.id === id ? withButtons(w, notice.card) : w));
    });
    const thread = store.turn(replyId)?.thread;
    if (thread) follow(channel.send(thread, tr`This needs you. See the card above`, notice.people));
  }

  /**
   * Someone clicked a card that needs a decision (in a private chat or in the thread): policy decides whether it
   * counts; if so, the card of this request is updated.
   */
  press(card: string, button: string, by: Identity): CardFeedback {
    const { desk, cards, follow, store } = this.#o;
    const { ticket, opened, ...feedback } = desk.press(card, button, by);
    const turn = ticket && store.turn(ticket.turnId);
    if (turn && feedback.card) feedback.card = withOrigin(this.#o, feedback.card, turn.thread, this.#said(turn));
    if (feedback.ok && feedback.card) follow(cards.replace(feedback.card));
    if (ticket) this.#decided(ticket);
    if (opened) this.opened(opened);
    return feedback;
  }

  #decided(ticket: Ticket) {
    const { store, replies, desk, kick, follow, remind } = this.#o;
    const turn = store.turn(ticket.turnId);
    if (!turn) return;
    const who = ticket.decidedBy?.name ?? tr`admin`;
    const ok = ticket.status === 'approved';
    const repo = desk.nameOf(ticket.ref);
    const now = store.latest(turn.replyId);
    const stopped = now?.status === 'stopped';
    const { action } = ticket;
    const [yes, not] = action
      ? [tr`run ${action.name}`, tr`${action.name} was not run`]
      : [tr`write to ${repo}`, tr`nothing was written to ${repo}`];
    const news = ok ? tr`${who} approved this once: ${yes}.` : tr`${who} rejected this; ${not}.`;
    if (ok && !stopped && replies.view(turn.replyId).phase === 'ended')
      replies.proceed(turn.replyId, tr`${who} approved; continuing`);
    replies.update(turn.replyId, (v) => {
      v.waits = v.waits.filter((w) => w.id !== ticket.id);
      v.facts.push(news);
      if (!ok) v.denied = tr`${who} rejected this; ${not}`;
    });
    // One that was stopped does not start by itself: the requester decides whether to go on.
    if (ok && !stopped && store.follow(turn, `${REDO}${ticket.id}`, '(Approved, doing it again)')) kick(turn.threadKey);
    if (!ok && now?.status !== 'running') follow(remind(turn.replyId));
  }

  /**
   * The group was enabled, or someone was authorized in direct mode (by clicking a card, or on the service's machine):
   * requests waiting for up to 7 days continue.
   */
  opened(key: string) {
    const { store, replies, kick } = this.#o;
    for (const turn of store.withStatus('held')) {
      if (choosing(replies.view(turn.replyId))) continue;
      // Only if they were waiting for their own authorization: those waiting for a group to be enabled in sandbox mode
      // still wait, even if the requester became an admin.
      const person = replies.view(turn.replyId).waits.some((w) => w.id === `use:${key}`);
      // Enabling another bot enables the group as well: the first bot's requests waiting for the group continue.
      const place = this.group(turn.thread) + (turn.thread.bot ? `#${turn.thread.bot}` : '');
      if (!person && place !== key && !key.startsWith(`${place}#`)) continue;
      const what = person ? tr`Access granted` : tr`The group is enabled`;
      const late = Date.now() - turn.createdAt > WAIT_MS;
      store.setStatus(turn.id, late ? 'rejected' : 'pending');
      replies.update(turn.replyId, (v) => {
        v.waits = [];
        if (!late) return void Object.assign(v, { phase: 'working', now: tr`${what}; continuing` });
        v.phase = 'refused';
        delete v.told;
        v.facts = [
          tr`${what}, but this task is more than ${WAIT_DAYS} days old, so it was not continued. If you still need it, mention the bot again.`,
        ];
      });
      if (!late) kick(turn.threadKey);
    }
  }

  /**
   * Starts a turn and returns the command for the agent. A turn that starts by itself after an approval, and one
   * resumed with a click after a stop, both claim everything approved for this person.
   * If an automatic one finds that the previous turn already claimed it all (two requests for one thing, approved one
   * after the other), there is no need to run and it returns undefined.
   */
  begin(turn: Turn): string | undefined {
    const { desk } = this.#o;
    const redo = turn.messageId.startsWith(REDO);
    const claim = redo || turn.messageId.startsWith(RETRY);
    const { id: turnId, sessionKey, commander } = turn;
    const claimed = desk.beginTurn({
      ...{ turnId, sessionKey, group: this.group(turn.thread), commander, redo: claim },
      ...{ bot: turn.thread.bot, job: this.#o.runs.job(turn) },
    });
    if (redo && !claimed.length) return undefined;
    const granted = [
      '(Team Harness) The access that was missing before has been approved. In this round you can:',
      ...claimed.map((t) => `- ${line(t)}, approved by ${t.decidedBy?.name ?? 'an admin'}`),
      'Redo the step that did not go through, then finish the original task and answer the original question in full. The access may only last for this round, so write everything you need to in this round. An action listed with parameters can be run once, with exactly those parameters.',
    ].join('\n');
    const own = redo ? '' : turn.prompt;
    const command = claimed.length ? [granted, own].filter(Boolean).join('\n\n') : own;
    const rejected = desk.rejections(sessionKey);
    if (!rejected.length) return command;
    const news = rejected.map((t) => `- ${line(t)}, rejected by ${t.decidedBy?.name ?? 'an admin'}`);
    return [
      '(Team Harness) The following access was rejected. Do not try these actions again:',
      ...news,
      '',
      command,
    ].join('\n');
  }

  end = (turnId: number) => this.#o.desk.endTurn(turnId);

  claim = (turn: Turn, ref: ResourceRef) => this.#o.desk.claim(this.group(turn.thread), turn.commander, ref);

  sensitive = (turn: Pick<Turn, 'thread'>) => this.#o.desk.sensitive(this.group(turn.thread));
}
