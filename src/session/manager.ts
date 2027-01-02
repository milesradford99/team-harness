// Session management: wires the parts together, receives messages and clicks from the channel, and picks up after a
// restart. How commands queue and how a turn starts and ends is in turn-queue.ts.
// One request has only one card (D-61); how it is updated is in replies.ts and its buttons are in reply-buttons.ts.
// For access and approvals see access.ts, for notes see notes.ts.
import type {
  Card,
  CardClick,
  CardFeedback,
  ChannelHandlers,
  InboundMessage,
  Inbox,
  Ticket,
  TicketNotice,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { TopicAccess } from './access.ts';
import { Acks } from './acks.ts';
import { Attachments } from './attachments.ts';
import { Bots } from './bots.ts';
import { Choices } from './choices.ts';
import { ColdTalk } from './cold-talk.ts';
import { Expiry } from './expiry.ts';
import { FollowUps } from './follow-ups.ts';
import { Front, type FrontOptions } from './front.ts';
import { FrontLookup } from './front-lookup.ts';
import { createInbox } from './inbox.ts';
import { InboxStore } from './inbox-store.ts';
import { Instant } from './instant.ts';
import { TopicLocks } from './lock.ts';
import { MyComputers } from './my-computers.ts';
import { TopicNotes } from './notes.ts';
import type { Changeable, SessionManagerOptions } from './options.ts';
import { PrivateCards } from './private-cards.ts';
import { type Retire, recycle, type Unsaved } from './recycle.ts';
import { Replies } from './replies.ts';
import { ReplyButtons } from './reply-buttons.ts';
import { replyOf } from './reply-view.ts';
import { recoverRunning } from './restart.ts';
import { Retries } from './retries.ts';
import { Running } from './running.ts';
import { isRun, lateThreads, Scheduling } from './scheduling.ts';
import { SessionStore, type Turn, threadKeyOf } from './store.ts';
import { TaskBots } from './task-bots.ts';
import { TaskSide } from './task-side.ts';
import { TaskStore } from './task-store.ts';
import { TaskView } from './task-view.ts';
import { Tasks } from './tasks.ts';
import { TopicRepos } from './topic-repos.ts';
import { TurnQueue } from './turn-queue.ts';
import { TurnRunner } from './turn-runner.ts';
import { WaitStore } from './wait-store.ts';
import { Waits } from './waits.ts';

type Click = Pick<CardClick, 'card' | 'button' | 'by'>;
const REMIND_AFTER_MS = 60_000;

export class SessionManager {
  readonly #o: SessionManagerOptions;
  /** The parts in use now; they can be replaced while running (change). */
  #now: Changeable;
  readonly #store: SessionStore;
  readonly #locks: TopicLocks;
  readonly #access: TopicAccess;
  readonly #bots: Bots;
  readonly #cards: PrivateCards;
  #notes: TopicNotes | undefined;
  readonly #repos: TopicRepos;
  readonly #marks: InboxStore;
  readonly #replies: Replies;
  readonly #buttons: ReplyButtons;
  readonly #choices: Choices;
  readonly #attachments: Attachments;
  readonly #log: (msg: string, level?: 'warn' | 'info') => void;
  readonly #queue: TurnQueue;
  readonly #followUps: FollowUps;
  readonly #running: Running;
  readonly #clocks: { start(): void; stop(): void }[];
  readonly #scheduling: Scheduling;
  readonly #retries: Retries;
  readonly #instant: Instant;
  /** Everyone's tasks that need attention, for the task page (D-96). */
  readonly inbox: Inbox;
  /** Starts a task its requester agreed to beforehand (D-136). */
  readonly assign: Tasks['assign'];
  /** Clicks already handled (the channel delivers the same event again). */
  readonly #clicks = new Set<string>();

  constructor(o: SessionManagerOptions) {
    this.#o = o;
    this.#now = o;
    const { db, desk, toolIndex, projects, log = () => {} } = o;
    const bots = new Bots(o.crew);
    [this.#log, this.#bots, this.#followUps] = [log, bots, new FollowUps(log)];
    const store = new SessionStore(db);
    const book = new TaskStore(db);
    const late = lateThreads({ db, channel: o.channel, view: (id) => replies.view(id), log });
    const { channel } = late;
    const replies = new Replies({
      ...{ db, store, channel, log },
      changed: (id) => void [tasks, scheduling.runs, choices].map((x) => x.changed(id)),
      dress: (id, v, card) => choices.dress(id, v, this.#now.taskPage ? acks.dress(id, v, card) : card),
      isTask: (key) => !!book.at(key) || isRun(key),
      entrySaid: (message) => (book.byMessage(message) ? '' : scheduling.entrySaid(message)),
    });
    const kick = (key: string) => this.#queue.kick(key);
    const busy = (key: string) => this.#queue.busy(key);
    const follow = this.#followUps.add;
    const acks = new Acks({ store, replies, follow });
    const choices = new Choices({ store, tasks: book, replies, kick, follow });
    const remind = (id: number) => this.#remind(id);
    const cold = new ColdTalk({ store, replies, bots, channel, busy, kick, follow, remind });
    const cards = new PrivateCards({ db, channel, log });
    const chatOf = (turn: Turn) => tasks.chatOf(turn);
    const scheduling: Scheduling = new Scheduling({
      ...{ ...late, db, desk, bots, sessions: store, replies, cards, kick, follow, log, chatOf },
      ...{ access: () => access, computers: () => computers, running: () => running },
      ...{ noticeMs: o.runNoticeMs, everyMs: o.lookEveryMs },
    });
    const { runs } = scheduling;
    const computers = new MyComputers({ db, bots, tasks: book, store, channel, scheduling, access: () => access });
    const about = { store, replies, cards, computers, runs };
    const access = new TopicAccess({ ...about, desk, bots, channel, kick, follow, remind, log });
    const scope = (turn: Turn) => access.group(turn.thread);
    const repos = new TopicRepos({ desk, bots, store, replies, scope, log });
    [this.#repos, this.#locks] = [repos, new TopicLocks(`${o.dataDir}/locks`)];
    const attachments = new Attachments({ store, channel, bots, locks: this.#locks, log });
    const running = new Running({ store, replies, bots, attachments, follow });
    const names = new TaskBots({ channel, bots, refusal: access.refusal });
    const view = new TaskView({ tasks: book, store, replies, names });
    const does = { attachments, running, kick, log, cold, keepReport: o.keepReport };
    const side = new TaskSide({ ...{ db, tasks: book, view, store, replies, channel, bots, names }, ...does });
    const waits = new Waits({
      ...{ waits: new WaitStore(db), store, replies, kick, follow, log, nameOf: view.nameFor },
      ...{ watcher: o.watcher, pushed: o.pushed, everyMs: o.lookEveryMs, background: o.background, bots },
      canRead: (thread, ref) => desk.canRead(access.group(thread), ref, thread.bot),
      busy,
    });
    const shared = { store, channel, bots, replies, access, repos, attachments, log, arrivals: scheduling.messages };
    const extras = { waits, scheduling: scheduling.tools, side, chatOf, toolIndex, projects };
    const its = { db, schedules: runs, computers, supplementMs: o.supplementMs };
    const runner = new TurnRunner({ ...shared, ...extras, ...its, notes: () => this.#notes, running });
    const tasks = new Tasks({
      ...{ tasks: book, view, store, channel, replies, attachments, bots, names, cold, busy, kick, follow, log },
      ...{ stop: (id, by) => this.#buttons.stop(id, by).ok, followed: waits.followed },
      arrived: (key, id) => running.arrived(key, id),
    });
    const lookup = new FrontLookup({ tasks, channel, replies, attachments });
    const front = this.#openFront({ store, channel, replies, tasks, runner, computers, lookup, log }, scope);
    const retries = new Retries({
      ...{ store, replies, bots, busy, kick, follow, remind, afterMs: o.retryAfterMs, everyMs: o.lookEveryMs },
      model: (turn) => runs.model(turn)?.name,
    });
    const expiry = new Expiry({ store, replies, cards, cold, follow, remind, everyMs: o.lookEveryMs });
    this.#clocks = [waits, expiry, retries, scheduling.clock];
    this.#retries = retries;
    this.#queue = new TurnQueue({
      ...{ store, replies, retries, bots, locks: this.#locks, access, cold, running, mail: side.mail, waits },
      ...{ front, runner, schedules: runs, follow, remind, log },
    });
    this.#instant = new Instant({ channel, access, book: () => this.#now.book, taskPage: () => this.#now.taskPage });
    [this.#running, this.#attachments, this.#choices] = [running, attachments, choices];
    this.#buttons = new ReplyButtons({
      ...{ store, replies, access, acks, choices, waits, cold, kick, follow, book: () => this.#now.book },
      abort: (id, by) => running.abort(id, by),
    });
    this.#marks = new InboxStore(db, !!o.taskPage);
    const shown = { channel, store, replies, cards, access, acks, handlers: this.handlers, scheduling };
    this.inbox = createInbox({ ...shown, desk, watcher: o.watcher, marks: this.#marks, tasks: book });
    [this.#store, this.#scheduling] = [store, scheduling];
    [this.#replies, this.#access, this.#cards, this.assign] = [replies, access, cards, tasks.assign];
    this.#notes = this.#openNotes(o.book);
  }

  /**
   * Replaces the configuration (D-109): turns that start later use it; what it returns resolves when all turns on the
   * old one are done.
   */
  change(next: Changeable): Promise<void> {
    const before = this.#now;
    this.#now = next;
    if (next.book !== before.book) this.#notes = this.#openNotes(next.book);
    if (!next.taskPage !== !before.taskPage) this.#marks.enable(!!next.taskPage);
    const done = next.crew === before.crew ? Promise.resolve() : this.#bots.replace(next.crew);
    // For those waiting for an account or a line, the reason may be gone now.
    this.#retries.release();
    return done;
  }

  #openNotes(book: Changeable['book']): TopicNotes | undefined {
    if (!book) return undefined;
    const { db, requests } = this.#o;
    const scope = (turn: Turn) => this.#access.group(turn.thread);
    const repos = (turn: Turn) => this.#repos.repos(turn);
    return new TopicNotes({ book, requests, db, bots: this.#bots, scope, log: this.#log, repos });
  }

  #openFront(
    o: Pick<FrontOptions, 'store' | 'channel' | 'replies' | 'tasks' | 'runner' | 'computers' | 'lookup' | 'log'>,
    scope: (turn: Turn) => string,
  ): Front {
    const { desk, frontLimitMs, version, keep } = this.#o;
    return new Front({
      ...{ ...o, limitMs: frontLimitMs, version, keep, locks: this.#locks },
      stopping: () => this.#queue.stopping,
      readable: (turn) => desk.readable(scope(turn), turn.thread.bot),
      discard: (old, turn) => {
        this.#notes?.forget(old.threadKey);
        this.#followUps.add(this.#bots.cleaner(turn).discard(old.sessionKey));
      },
    });
  }

  /**
   * Callbacks of the adapter. Each does the essential part synchronously and returns at once, as the channel expects
   * quick confirmation.
   */
  readonly handlers: ChannelHandlers = {
    message: (got: InboundMessage): void => {
      const msg = { ...got, thread: this.#scheduling.channel.inbound(got.thread) };
      // Ordinary messages are only context: history is fetched from the channel when the bot is mentioned (D-51), so
      // nothing to do here. Only a mention is a command.
      if (!msg.mentionsBrain) return;
      const instant = this.#instant.answer(msg);
      if (instant) this.#followUps.add(instant);
      if (instant || this.#access.answer(msg)) return;
      const key = threadKeyOf(this.#o.channel.name, msg.thread);
      const { attachments, quotes } = msg;
      const more = { attachments, ...(quotes ? { brief: { quoted: quotes } } : {}) };
      const id = this.#store.enqueue(key, msg.id, msg.thread, msg.sender, msg.text, more);
      if (id === undefined) return;
      this.#choices.passed(key, msg.sender);
      if (this.#queue.busy(key)) this.#running.arrived(key, id);
      this.#queue.kick(key);
    },
    posted: (msg) => this.#scheduling.messages.posted(msg),
    click: (click: CardClick): CardFeedback => {
      if (this.#clicks.has(click.id)) return { ok: false, text: tr`This was already handled` };
      this.#clicks.add(click.id);
      const reply = replyOf(click.card);
      if (reply) return this.#buttons.press(reply, click);
      return this.#scheduling.press(click) ?? this.#access.press(click.card, click.button, click.by);
    },
  };

  /**
   * An admin clicked a card waiting for them in the admin console (D-112): the same path as clicking in the chat, and
   * whoever clicks first counts.
   */
  local = (click: Click): CardFeedback =>
    this.#scheduling.press(click, 'machine') ?? this.#access.press(click.card, click.button, click.by);

  /** An approval request was opened: shown on the card of that request and sent privately to those who can approve. */
  announce = (t: Ticket, notice: TicketNotice, turnId: number): void => this.#access.announce(t, notice, turnId);

  /** Model requests work again; for the admins, what became of the interrupted tasks. */
  resumed = (): string => this.#retries.news();

  /** A group was enabled or someone was authorized, but not on this card: requests waiting for it continue. */
  opened = (key: string): void => this.#access.opened(key);

  /**
   * Sends several people a private card that belongs to no request, such as a notice to admins. Returns false if nobody
   * got it.
   */
  tell = (card: Card, people: string[]): Promise<boolean> => this.#cards.send(card, people);
  /** The card has an outcome; replace everyone's copy. */
  settle = (card: Card): Promise<void> => this.#cards.replace(card);
  /** No outcome yet, only the content changed; update everyone's copy. */
  refresh = (card: Card): Promise<void> => this.#cards.refresh(card);

  /**
   * How many tasks of a bot are waiting for the account's quota (D-105), and continuing them at once when an account is
   * available.
   */
  waitingAccount = (bot: string | undefined): number => this.#retries.waiting(bot);
  accountReady = (): void => this.#retries.release();

  /**
   * Called when the service starts: turns that were running when it last exited are marked as interrupted, leftover
   * processes are cleaned up and each continues once by itself (restart.ts), then the queue is handled;
   * expired attachments are cleaned up regularly from now on.
   */
  async recover(): Promise<void> {
    this.#replies.resend();
    const clean = async (turn: Turn) => {
      await this.#bots.cleaner(turn).cleanup(turn.sessionKey);
      await this.#notes?.discardTemp(turn);
      this.#access.end(turn.id);
    };
    const [store, replies, locks] = [this.#store, this.#replies, this.#locks];
    await recoverRunning({ store, replies, locks, clean, remind: (id) => this.#followUps.add(this.#remind(id)) });
    for (const turn of this.#store.withStatus('pending')) this.#queue.kick(turn.threadKey);
    this.#attachments.keepClean();
    for (const c of this.#clocks) c.start();
  }

  /**
   * The service is about to exit: no new turns. Running ones end with the process and stay recorded as running, to
   * continue at the next start;
   * otherwise an agent that systemd kills first when stopping the service would look like a failed task.
   */
  stop() {
    this.#queue.stop();
    this.#store.pause();
    for (const c of this.#clocks) c.stop();
  }

  /** Recycles threads without activity since before (D-75), see recycle.ts. */
  recycle(before: Date, unsaved: Unsaved, retire: Retire): Promise<number> {
    return recycle({ store: this.#store, locks: this.#locks, log: this.#log }, before, unsaved, retire);
  }

  /** Waits until every queued command in this process is handled and every card has been delivered. */
  async idle(): Promise<void> {
    for (;;) {
      const busy = [...this.#queue.pending, ...this.#followUps.pending, ...this.#replies.sending];
      if (!busy.length) return;
      await Promise.all(busy);
    }
  }

  readonly #remind = (replyId: number) => this.#replies.remind(replyId, this.#o.remindAfterMs ?? REMIND_AFTER_MS);
}
