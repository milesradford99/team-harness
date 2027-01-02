// What the agent is told when a turn starts: the thread's messages since last time, attachments, and context that came
// along; the front and tasks each put it together differently.
import type { ChannelAdapter, HistoryMessage } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { analysisBrief } from './analysis.ts';
import type { Attachments } from './attachments.ts';
import { LOOK_BACK, STARTED_OVER } from './cold-talk.ts';
import { briefFor, inOrder, promptWithContext, type Shown, shownMessages } from './context.ts';
import { filesIn, withBrief } from './front-prompt.ts';
import type { TurnOutput } from './notes.ts';
import { shortBrief } from './recent-chat.ts';
import type { Replies } from './replies.ts';
import { RECYCLED, restartNote } from './restart.ts';
import { againNote } from './retries.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import type { SessionStore, Topic, Turn } from './store.ts';
import { type Given, Supplements, supplement } from './supplement.ts';
import type { Extra } from './task-side.ts';
import { unattended } from './turn-kinds.ts';
import type { Role } from './turn-setup.ts';

export interface TurnInputOptions {
  store: SessionStore;
  channel: ChannelAdapter;
  attachments: Attachments;
  replies: Replies;
  schedules: ScheduleRuns;
  /** How long the instructions of a group count before they are read again. */
  supplementMs?: number | undefined;
}

const NOTHING: Given = { prompt: '', known: '' };

/** The situation of this turn, needed for all of them. */
export interface Start {
  turn: Turn;
  topic: Topic | undefined;
  /** The session that can be resumed. */
  resume: string | undefined;
  /** The requester chose to start a new conversation (D-130). */
  over: boolean;
  /** Earlier conversations of the thread can be looked up. */
  past: boolean;
  out: TurnOutput;
  signal: AbortSignal;
}

/** What is sent to the agent, and how far the history was read. */
export interface Input {
  text: string;
  cursor: string | undefined;
  /** The end of the system prompt: the group's instructions (D-128). */
  system: string;
  /**
   * That they changed, placed before text. Kept apart because text is stored as the question of notes, which may be
   * compared in other groups.
   */
  news: string;
  /** What the session has of them once it has read this. */
  given: Given;
}

export class TurnInput {
  readonly #o: TurnInputOptions;
  readonly #supplements: Supplements;

  constructor(o: TurnInputOptions) {
    this.#o = o;
    this.#supplements = new Supplements(o.channel, o.supplementMs);
  }

  async forFront(s: Start, role: Role): Promise<Input> {
    // A new session of the front always needs to know what was discussed before.
    const [{ page, shown }, news] = await Promise.all([this.#history(s, !s.resume), this.#supplement(s)]);
    this.#o.attachments.open(s.turn);
    const { lines } = await this.#bring(s, shown, role.also);
    const text = this.#recycled(s) + role.prompt(inOrder(shown, lines, !s.resume));
    return { text, cursor: page.cursor, ...news };
  }

  async forTask(s: Start, command: string, extra: Extra | undefined): Promise<Input> {
    const { turn, topic, resume } = s;
    const last = topic?.agentSessionId;
    const [{ page, shown, how }, news] = await Promise.all([this.#history(s, !resume && !!last), this.#supplement(s)]);
    const brief = shortBrief(briefFor(this.#o.store, turn, resume));
    const expired = this.#o.attachments.open(turn);
    const { lines } = await this.#bring(s, shown, filesIn(brief));
    const now = resume ? undefined : (this.#o.schedules.brief(turn) ?? analysisBrief(this.#o.store, turn));
    const over = s.over ? `${STARTED_OVER}${s.past ? ` ${LOOK_BACK}` : ''}\n\n` : '';
    const before = this.#recycled(s) + over + expired + (now ? `${now}\n\n` : '');
    // Interrupted before the session even started: nothing was half done, so it starts as it was.
    const own = last ? againNote(turn, restartNote(turn, command, this.#o.store)) : command;
    const by = unattended(turn) ? undefined : turn.commander;
    const asked = promptWithContext(page, turn.messageId, by, own, ...how, lines, !!extra);
    return { text: before + withBrief(brief, lines, asked, extra?.before()), cursor: page.cursor, ...news };
  }

  /** A new session was given nothing yet; one whose first turn broke off may have missed it, so it is told. */
  async #supplement({ turn, topic, resume }: Start) {
    const now = await this.#supplements.of(turn.thread);
    const before = resume ? (topic?.supplement ?? NOTHING) : undefined;
    return supplement(now, before);
  }

  async #history({ turn, topic, resume }: Start, again: boolean) {
    const cursor = resume ? topic?.historyCursor : undefined;
    // The contract requires an empty page when history is unavailable; even if it throws, the command must not fail
    // with it: the mention itself is still a command.
    const none = () => ({ messages: [], cursor, omitted: 0 });
    const read = await this.#o.channel.history(turn.thread, cursor).catch(none);
    // If the session cannot be resumed, the bot's earlier answers are needed too; the platform's history does not have
    // them.
    const page = { ...read, messages: this.#o.replies.recall(read.messages, !resume) };
    const how = [!cursor, again] as const;
    return { page, how, shown: shownMessages(page, turn.messageId, ...how) };
  }

  #recycled({ topic, out }: Start): string {
    if (!topic?.recycled) return '';
    out.fact(tr`The working directory was prepared again; temporary files outside the repositories were cleaned up.`);
    return `${RECYCLED}\n\n`;
  }

  /** Fetching attachments: first those of the command itself, then the others from new to old. */
  async #bring({ turn, out, signal }: Start, { head, tail, after }: Shown, also: HistoryMessage[]) {
    const others = [...also, ...[...head, ...tail, ...after].reverse()];
    const own = { id: turn.messageId, attachments: turn.attachments };
    // The quoted message may be among the recent ones; it is only fetched once.
    const messages = [...new Map([own, ...others].reverse().map((m) => [m.id, m])).values()].reverse();
    const got = await this.#o.attachments.bring(turn, messages, signal);
    for (const fact of got.facts) out.warn(fact);
    return got;
  }
}
