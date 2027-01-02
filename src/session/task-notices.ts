// When a task asks something, finishes, fails or waits for someone, the front is told and tells the requester in the
// main chat (D-69).
// If the front does not say it, the service sends it as it is: a result must not be lost because the front failed.
import type { Question, ThreadRef } from '../contracts/index.ts';
import { smooth } from './acks.ts';
import { type Bots, sameBot } from './bots.ts';
import type { TaskLine } from './front-prompt.ts';
import type { Replies } from './replies.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskBots } from './task-bots.ts';
import { askPlainly, detailsOf, lineOf, MAX_NEWS, tellPlainly } from './task-status.ts';
import type { Task, TaskStore } from './task-store.ts';
import { threadKeyOf } from './thread-key.ts';
import { ASKED, ENDED, FORWARD, numberOf, PROXY, RELAYED, unattended } from './turn-kinds.ts';

/**
 * How many times in a row the same task may be answered on the requester's behalf; after that the requester is asked.
 */
const MAX_PROXY = 3;
/** How many times the front may be woken since a person last spoke to it; beyond that the service sends directly. */
const MAX_NOTICES = 20;

const UNASKED =
  'This round was started automatically by a message from another task; the requester did not ask for anything new.';

/** A notice for the front. */
export interface Notice {
  task: Task;
  /** Which turn of the task. */
  round: number;
  /** The task's thread, and the requester. */
  thread: ThreadRef;
  owner: string;
  line: TaskLine;
  details: string[];
  questions: Question[] | undefined;
  /**
   * It went well and is only waiting for checks or a time, or only handled messages from other tasks: nothing new, so
   * it may be left unsaid.
   */
  optional: boolean;
  /** No need for the front to think; send plain directly. */
  tired: boolean;
  /** Why it may not answer by itself and has to ask the requester. */
  mustAsk: string | undefined;
  /** What the service sends if the front says nothing. */
  plain: string;
}

export interface TaskNoticesOptions {
  tasks: TaskStore;
  store: SessionStore;
  replies: Replies;
  bots: Bots;
  names: TaskBots;
  kick: (threadKey: string) => void;
}

/** The main chat of the task; the bot that runs it does the talking. */
export function mainOf(task: Task, { thread }: Pick<Turn, 'thread'>): ThreadRef {
  const [, space] = JSON.parse(task.frontKey) as [string, string];
  return { space, thread: '', ...sameBot(thread) };
}

export class TaskNotices {
  readonly #o: TaskNoticesOptions;

  constructor(o: TaskNoticesOptions) {
    this.#o = o;
  }

  /**
   * Which front tells it: the one that last handed it words, since that is who the person is talking to (D-108). If
   * that bot is gone, the one running the task does.
   */
  #front(task: Task, first: Turn): ThreadRef {
    const { store, bots } = this.#o;
    const last = store.relayed(task.threadKey, first.id);
    const from = last && numberOf(last, FORWARD);
    const main = from === undefined ? undefined : store.turn(from)?.thread;
    return main && bots.serves(main) ? main : mainOf(task, first);
  }

  /**
   * A request the front handed over has stopped: queue it for the front. What a person said in the thread is answered
   * there and need not be repeated; neither does one that somebody stopped.
   * The same situation of the same turn is only told once (by message id).
   */
  report(task: Task, first: Turn) {
    const { store, replies, kick } = this.#o;
    if (!store.includes(first.id, RELAYED)) return;
    const v = replies.view(first.id);
    if (v.ending.how === 'stopped') return;
    const turn = store.latest(first.id) ?? first;
    const waiting = v.waits.length || v.watching?.length || v.paused;
    const messageId = v.asking ? `${ASKED}${turn.id}` : `${ENDED}${turn.id}${waiting ? ':wait' : ''}`;
    // A turn run for messages from other tasks has nobody speaking: if the front wants to start a task, it can only go
    // by what a person last said (INV-15).
    const words = unattended(first) ? (store.lastSaid(task.threadKey) ?? first) : first;
    const { commander, prompt, attachments, brief } = words;
    const main = this.#front(task, first);
    const [channel] = JSON.parse(task.frontKey) as [string];
    const key = threadKeyOf(channel, main);
    const id = store.enqueue(key, messageId, main, commander, prompt, {
      attachments,
      brief: brief.quoted ? { quoted: brief.quoted } : undefined,
    });
    if (id === undefined) return;
    replies.update(id, { quiet: true, front: true });
    kick(key);
  }

  /**
   * Which notice this turn of the front is; if the task is running again or someone answered the question, there is
   * nothing to say any more.
   */
  read(turn: Turn): Notice | undefined {
    const { tasks, store, replies, names } = this.#o;
    const about = store.turn(numberOf(turn, ASKED) ?? numberOf(turn, ENDED) ?? 0);
    const task = about && tasks.at(about.threadKey);
    if (!task || store.latest(about.replyId)?.id !== about.id) return undefined;
    const v = replies.view(about.replyId);
    const questions = v.asking?.questions;
    const asked = numberOf(turn, ASKED) !== undefined;
    if (v.phase === 'working' || v.phase === 'queued' || asked !== !!questions) return undefined;
    const owner = about.commander.name;
    const unasked = store.unasked(about.replyId);
    return {
      ...{ task, round: about.replyId, thread: about.thread, owner, questions },
      line: lineOf(
        { id: task.id, title: task.title, owner, bot: names.other(turn.threadKey, task.threadKey) },
        v,
        MAX_NEWS,
      ),
      details: [...(unasked ? [UNASKED] : []), ...detailsOf(v)],
      optional: (unasked || !!v.watching?.length) && smooth(v),
      tired: store.countSinceHuman(turn.threadKey, ASKED, ENDED) > MAX_NOTICES,
      mustAsk:
        store.countSinceHuman(task.threadKey, PROXY) >= MAX_PROXY
          ? 'you have already answered several questions of this task in a row'
          : task.computer && !about.thread.private
            ? `the task works on the computer of ${owner}, so only they can answer it`
            : names.unheard(turn, about),
      plain: questions ? askPlainly(v) : tellPlainly(v),
    };
  }
}
