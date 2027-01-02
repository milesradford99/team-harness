// How the parts of scheduled tasks fit together (D-101): session management only deals with this file.
import type { DatabaseSync } from 'node:sqlite';
import type { AccessDesk, CardClick, CardFeedback, ChannelAdapter, ThreadRef, TurnTool } from '../contracts/index.ts';
import type { TopicAccess } from './access.ts';
import type { Bots } from './bots.ts';
import type { MyComputers } from './my-computers.ts';
import type { PrivateCards } from './private-cards.ts';
import type { Replies } from './replies.ts';
import type { ReplyView } from './reply-view.ts';
import { RunThreads } from './run-threads.ts';
import type { Running } from './running.ts';
import { entryCard, openingOf } from './schedule-cards.ts';
import { ScheduleClock } from './schedule-clock.ts';
import { ScheduleComputers } from './schedule-computers.ts';
import { ScheduleMessageStore } from './schedule-message-store.ts';
import { ScheduleMessages } from './schedule-messages.ts';
import { ScheduleMoves } from './schedule-move.ts';
import { ScheduleNotifier } from './schedule-notify.ts';
import { scheduleDest } from './schedule-place.ts';
import { ScheduleRooms } from './schedule-rooms.ts';
import { ScheduleRuns } from './schedule-runs.ts';
import { ScheduleSetup } from './schedule-setup.ts';
import { type Run, type Schedule, ScheduleStore, type Spec } from './schedule-store.ts';
import { stampIn } from './schedule-time.ts';
import { scheduleTools } from './schedule-tools.ts';
import { Schedules, type Where } from './schedules.ts';
import type { SessionStore, Turn } from './store.ts';

export interface SchedulingOptions {
  db: DatabaseSync;
  desk: AccessDesk;
  channel: RunThreads;
  store: ScheduleStore;
  arrivals: ScheduleMessageStore;
  sessions: SessionStore;
  replies: Replies;
  cards: PrivateCards;
  access: () => TopicAccess;
  computers: () => MyComputers;
  bots: Pick<Bots, 'all' | 'of'>;
  running: () => Running;
  chatOf: (turn: Turn) => ThreadRef | undefined;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
  noticeMs?: number | undefined;
  everyMs?: number | undefined;
}

/**
 * The channel as the session layer uses it: the thread of a scheduled task is only opened when there is something to
 * say.
 */
export function lateThreads(o: {
  db: DatabaseSync;
  channel: ChannelAdapter;
  view: (replyId: number) => Readonly<ReplyView>;
  log: (msg: string) => void;
}): { store: ScheduleStore; arrivals: ScheduleMessageStore; channel: RunThreads } {
  const { db, view, log } = o;
  const store = new ScheduleStore(db);
  const arrivals = new ScheduleMessageStore(db);
  const about = (run: Run) => {
    const s = store.get(run.scheduleId) as Schedule;
    return [s, s.spec as Spec] as const;
  };
  const channel = new RunThreads({
    ...{ store, channel: o.channel, log },
    entry: (run) => entryCard(run, about(run)[1], view(run.turnId ?? 0), run.topic),
    opening: (run) => openingOf(...about(run), run, arrivals.of(run.id)),
  });
  return { store, arrivals, channel };
}

/** Whether this conversation is a run of a scheduled task. */
export const isRun = (threadKey: string) => /^run:\d+$/.test((JSON.parse(threadKey) as string[])[2] ?? '');

export class Scheduling {
  readonly #o: SchedulingOptions;
  readonly #moves: ScheduleMoves;
  readonly channel: RunThreads;
  readonly runs: ScheduleRuns;
  readonly store: ScheduleStore;
  readonly computers: ScheduleComputers;
  readonly schedules: Schedules;
  readonly clock: ScheduleClock;
  readonly messages: ScheduleMessages;

  constructor(o: SchedulingOptions) {
    this.#o = o;
    this.channel = o.channel;
    this.store = o.store;
    const { store, channel, desk, cards, follow, log } = o;
    const group = (t: ThreadRef) => o.access().group(t);
    const notifier = new ScheduleNotifier({ cards, botName: channel.botName, follow });
    this.runs = new ScheduleRuns({ ...o, messages: o.arrivals, notifier, refresh: (id) => channel.refresh(id) });
    const { runs } = this;
    this.computers = new ScheduleComputers(store, runs);
    this.schedules = new Schedules({ ...{ store, desk, group, channel, cards, notifier, runs, follow, log } });
    const { schedules } = this;
    const refusal: TopicAccess['refusal'] = (thread, who) => o.access().refusal(thread, who);
    const rooms = new ScheduleRooms({ desk, group, channel, bots: o.bots.all });
    const setup = new ScheduleSetup({ ...o, schedules, rooms, notifier, refusal });
    this.#moves = new ScheduleMoves({
      ...{ store, schedules, desk, group, channel, cards, notifier, follow, log, rooms, setup },
      allowed: (thread, who) => o.access().allowed(thread, who),
    });
    this.messages = new ScheduleMessages({ ...o, messages: o.arrivals, runs, notifier });
    const { messages } = this;
    const away = (s: Schedule) =>
      !!s.spec?.computer && o.computers().away({ thread: scheduleDest(s) }, s.owner, s.spec.computer.id);
    const moves = this.#moves;
    this.clock = new ScheduleClock({ ...o, messages, access: { refusal }, notifier, schedules, runs, moves, away });
  }

  /** Whether the click was on a card of a scheduled task; returns undefined if not. */
  press = (click: Pick<CardClick, 'card' | 'button' | 'by'>, where?: Where): CardFeedback | undefined =>
    this.schedules.press(click, where) ?? this.#moves.press(click);

  tools = (turn: Turn): TurnTool[] =>
    scheduleTools({ ...this.#o, schedules: this.schedules, botName: this.channel.botName }, turn);

  /**
   * Which run a line in the main chat is about and what its conclusion is: if someone replies to it later, the front
   * understands. Returns undefined for other messages.
   */
  entrySaid(message: string): string | undefined {
    const { store, replies } = this.#o;
    const run = store.byMessage(message);
    const spec = run && store.get(run.scheduleId)?.spec;
    if (!spec) return undefined;
    const said = run.turnId === undefined ? undefined : replies.concluded(run.turnId);
    return `(Result of the scheduled task "${spec.title}" on ${stampIn(spec.when.zone, run.plannedAt)}) ${said ?? 'No result yet'}`;
  }
}
