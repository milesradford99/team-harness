// Tasks started by the front (D-69): start, forward, stop, answer on the requester's behalf. Their line in the main
// chat is in task-entries.ts, telling the front is in task-notices.ts.
// The requester and the original words only come from what triggered this turn of the front, whatever the agent says
// (INV-15).
import { setTimeout as delay } from 'node:timers/promises';
import type { ChannelAdapter, HistoryMessage, Identity, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Analysis } from './analysis.ts';
import type { Attachments } from './attachments.ts';
import { type Bots, sameBot } from './bots.ts';
import type { ColdTalk } from './cold-talk.ts';
import { openingText } from './front-prompt.ts';
import type { Replies } from './replies.ts';
import { end } from './reply-view.ts';
import { sameOne } from './running.ts';
import { type SessionStore, type Turn, threadKeyOf } from './store.ts';
import type { TaskBots } from './task-bots.ts';
import { type Changes, TaskChanges } from './task-changes.ts';
import { TaskEntries } from './task-entries.ts';
import { mainOf, type Notice, TaskNotices } from './task-notices.ts';
import type { Task, TaskStore } from './task-store.ts';
import type { TaskView } from './task-view.ts';
import { samePlace } from './thread-key.ts';
import { ASKED, ENDED, FORWARD, numberOf, PAGE, PROXY, RELAYED, TASK } from './turn-kinds.ts';

/**
 * The images are sent before it starts, so the thread shows the original words, the images and the progress in that
 * order; on a slow network it waits at most this long, the images follow later and the task is not held up.
 */
const IMAGES_FIRST_MS = 5000;

export interface TasksOptions {
  tasks: TaskStore;
  view: TaskView;
  store: SessionStore;
  channel: ChannelAdapter;
  replies: Replies;
  attachments: Attachments;
  bots: Bots;
  names: TaskBots;
  /** Whether the requester has to choose the conversation before the task continues (D-130). */
  cold: Pick<ColdTalk, 'asks'>;
  /** Stops a request, the same as clicking "Stop" on the card; returns false if nothing is running. */
  stop: (replyId: number, by: Identity) => boolean;
  /** Which requests of this thread still follow pull requests. */
  followed: (threadKey: string) => number[];
  /**
   * A new turn arrived in the thread; the requester's own words go to the running turn. Returns whether they were
   * handed over.
   */
  arrived: (threadKey: string, id: number) => boolean;
  busy: (threadKey: string) => boolean;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

/** What a task is started from: the words that triggered this turn of the front, and the chat at the time. */
export interface Origin {
  /** This turn of the front. */
  turn: Turn;
  /** Who said it, the original words, and what came with them. */
  said: Turn;
  chat: HistoryMessage[];
  /** There is more chat before this: from which moment to page back. */
  earlier?: number | undefined;
}

const briefOf = ({ said, chat, earlier }: Origin, note: string | undefined) => ({
  chat,
  ...(earlier ? { earlier } : {}),
  ...(said.brief.quoted ? { quoted: said.brief.quoted } : {}),
  ...(note ? { note } : {}),
});

/** Whether this turn of the front was not started by words sent in the chat: a notice from a task, or the task page. */
const unheard = (store: SessionStore, turn: Turn): boolean => {
  const said = store.turn(turn.replyId) ?? turn;
  return [ASKED, ENDED, PAGE].some((k) => said.messageId.startsWith(k));
};

/** The first turn of a task and the message that opens its thread. */
interface Beginning extends Pick<Turn, 'prompt' | 'attachments' | 'brief'> {
  who: Identity;
  opening: string;
  computer: string | undefined;
  unheard: boolean;
}

export class Tasks {
  readonly #o: TasksOptions;
  readonly #entries: TaskEntries;
  readonly #notices: TaskNotices;
  readonly #changes: TaskChanges;

  constructor(o: TasksOptions) {
    this.#o = o;
    this.#entries = new TaskEntries(o);
    this.#notices = new TaskNotices(o);
    this.#changes = new TaskChanges(o);
  }

  /**
   * Starts a new one: a line with its name in the main chat and a thread below it, whose first message has the original
   * words and the note; after that it is like any thread.
   */
  async start(from: Origin, title: string, note?: string, computer?: string): Promise<Task> {
    const { turn, said } = from;
    const task = await this.#begin(turn.thread, title, {
      ...{ computer, unheard: unheard(this.#o.store, turn), opening: openingText(said, note) },
      ...{ who: said.commander, prompt: said.prompt, attachments: said.attachments, brief: briefOf(from, note) },
    });
    const first = this.#o.store.first(task.threadKey);
    if (first) this.#link(turn, title, first.thread);
    return task;
  }

  /** Starts one that no turn of the front asked for: what its requester agreed to beforehand (D-136). */
  assign = (main: ThreadRef, { title, problems, ...a }: Analysis): Promise<Task> =>
    this.#begin(main, title, { ...a, computer: undefined, unheard: true, attachments: [], brief: { problems } });

  async #begin(main: ThreadRef, title: string, b: Beginning): Promise<Task> {
    const { tasks, store, channel, kick, log } = this.#o;
    const id = tasks.add(threadKeyOf(channel.name, main), title, b.computer, b.unheard);
    let ref: string | undefined;
    try {
      ref = await this.#entries.open(main, id, title);
      const topic = await channel.open({ ...main, ref }, b.opening);
      const thread = { ...topic, ...sameBot(main) };
      const threadKey = threadKeyOf(channel.name, thread);
      tasks.open(id, threadKey, ref);
      const first = store.enqueue(threadKey, `${TASK}${id}`, thread, b.who, b.prompt, {
        attachments: b.attachments,
        brief: b.brief,
      });
      if (first === undefined) throw new Error(tr`The thread is already in use`);
      await Promise.race([this.#showImages(first), delay(IMAGES_FIRST_MS, undefined, { ref: false })]);
      kick(threadKey);
      return tasks.byId(id) as Task;
    } catch (e) {
      log(tr`Cannot start task ${id}: ${(e as Error).message}`);
      if (ref) await this.#entries.failed(main, id, title, ref).catch(() => {});
      throw new Error('The task could not be started because the chat service is unavailable at the moment');
    }
  }

  /**
   * Forwards to an existing task, as in D-70: the requester's own words go to the running turn right away, others'
   * queue for a turn of their own. Returns what to tell the front.
   * The words are posted in the thread first, so readers know what the following answer is about.
   */
  async forward(from: Origin, task: Task, note?: string): Promise<string> {
    const { store, replies, channel, names, busy, arrived, kick, log } = this.#o;
    const { turn, said } = from;
    const last = store.last(task.threadKey);
    if (!last) throw new Error('The task has not started yet');
    const refused = await names.unreachable(turn.thread, last.thread, said.commander);
    if (refused) throw new Error(`Not passed on to #${task.id}: ${refused}.`);
    // Forwarded by another bot: what that bot said itself looks like someone else's words to the bot running the task.
    const via = turn.thread.bot === last.thread.bot ? undefined : names.name(turn.thread.bot);
    const theirs = (m: HistoryMessage): HistoryMessage =>
      via && m.fromBrain ? { ...m, fromBrain: false, sender: { name: tr`the bot "${via}"` } } : m;
    const brief = briefOf({ ...from, chat: from.chat.map(theirs) }, note);
    const mine = sameOne(last.commander, said.commander);
    await channel
      .send(last.thread, openingText(said, note, via))
      .catch((e: Error) => log(tr`Cannot post the forwarded words in the thread of task ${task.id}: ${e.message}`));
    // It is waiting for an answer from this person: these words are the answer.
    const answered = mine && !!replies.view(last.replyId).asking;
    const id = store.enqueue(task.threadKey, `${FORWARD}${turn.id}`, last.thread, said.commander, said.prompt, {
      attachments: said.attachments,
      brief,
      replyId: answered ? last.replyId : undefined,
    });
    this.#link(turn, task.title, last.thread);
    if (id === undefined) return `This message was already passed on to #${task.id}.`;
    void this.#showImages(id);
    if (answered) replies.proceed(last.replyId, tr`Answer received; continuing`);
    else if (busy(task.threadKey)) {
      if (arrived(task.threadKey, id)) return `Passed on to #${task.id}, which reads it after its current step.`;
      const { name } = store.turn(last.replyId)?.commander ?? last.commander;
      return `Passed on to #${task.id}. It is working on a request from ${name}, so this message is queued as a separate round.`;
    }
    const asks = this.#o.cold.asks({ ...last, commander: said.commander });
    kick(task.threadKey);
    if (asks)
      return `Passed on to #${task.id}, but it has not started. Its earlier conversation is long and was idle for a while, so a card in its thread asks ${said.commander.name} to choose between a new conversation and the earlier one. Tell them to choose there, since only they can. You will be notified when it is done.`;
    return `Passed on to #${task.id}, which continues its earlier conversation. You will be notified when it is done.`;
  }

  /**
   * Puts a link to this task on the card of this turn, without relying on the front to write it. Only once per task.
   */
  #link(front: Turn, name: string, thread: ThreadRef) {
    this.#o.replies.update(front.replyId, (v) => {
      v.topics ??= [];
      if (!v.topics.some((t) => t.thread.thread === thread.thread)) v.topics.push({ name, thread });
    });
  }

  /** The images that came with the original words are shown in the thread as well. */
  #showImages(id: number): Promise<void> {
    const { store, attachments, follow } = this.#o;
    const turn = store.turn(id);
    const showing = turn ? attachments.showImages(turn) : Promise.resolve();
    follow(showing);
    return showing;
  }

  /** Stops what is running, queued, waiting for a result or waiting for an answer, all together. */
  stop(task: Task, by: Identity): string {
    const { store, replies } = this.#o;
    const active = (['running', 'pending', 'held'] as const).flatMap((s) => store.withStatus(s));
    const doing = new Set(active.filter((t) => t.threadKey === task.threadKey).map((t) => t.replyId));
    const last = store.last(task.threadKey)?.replyId;
    // When a running one is stopped, following is only paused; if nothing is running, following stops as well.
    const ids = new Set([...doing, ...(last === undefined ? [] : [last])]);
    if (!doing.size) for (const id of this.#o.followed(task.threadKey)) ids.add(id);
    let stopped = false;
    for (const id of ids) {
      const { phase, asking, waits, watching } = replies.view(id);
      const waiting = phase === 'ended' && (asking || waits.length || watching?.length);
      const done = this.#o.stop(id, by);
      if (waiting && !doing.has(id)) {
        // An approval that comes later does not start it again, the same as when stopped while running.
        store.setStatus(store.latest(id)?.id ?? id, 'stopped');
        replies.update(id, (v) => {
          v.waits = [];
          delete v.asking;
          end(v, { how: 'stopped', by: by.name }, 0);
        });
      }
      stopped ||= done || !!waiting;
    }
    return stopped ? tr`#${task.id} was stopped.` : tr`#${task.id} has already ended; there is nothing to stop.`;
  }

  /**
   * The front answers on the requester's behalf. It is written in the task's thread, and the task is told it is not the
   * requester's own words (INV-15).
   */
  answer(turnId: number, answer: string, basis: string): boolean {
    const { store, replies, kick } = this.#o;
    const asked = store.turn(turnId);
    if (!asked || !this.#asking(asked)) return false;
    const prompt = [
      '(Team Harness) The front desk agent answered your question for the requester, based on the chat. The requester did not say this themselves:',
      `Answer: ${answer}`,
      `Basis: ${basis}`,
      'Continue with the original task. If this answer contradicts what you know, ask again.',
    ].join('\n');
    if (store.follow({ ...asked, attachments: [], brief: {} }, `${PROXY}${turnId}`, prompt) === undefined) return false;
    const fact = tr`Answered from the chat: ${answer} (based on: ${basis}). If this is wrong, please correct it.`;
    replies.proceed(asked.replyId, tr`Answer received; continuing`);
    replies.update(asked.replyId, (v) => void v.facts.push(fact));
    kick(asked.threadKey);
    return true;
  }

  /** This turn of the task is still waiting for an answer. */
  #asking(turn: Turn): boolean {
    const { store, replies } = this.#o;
    return store.latest(turn.replyId)?.id === turn.id && !!replies.view(turn.replyId).asking;
  }

  /**
   * A request started or stopped: updates the line in the main chat, and tells the front about one that stopped. The
   * same state may be reported several times.
   */
  changed(replyId: number) {
    const { store, replies, tasks } = this.#o;
    const first = store.turn(replyId);
    const task = first && tasks.at(first.threadKey);
    if (!task) return;
    this.#entries.refresh(task, mainOf(task, first));
    const { phase } = replies.view(replyId);
    if (phase === 'ended' || phase === 'refused') this.#notices.report(task, first);
  }

  /** Which notice this turn of the front is. */
  notice = (turn: Turn): Notice | undefined => this.#notices.read(turn);

  /**
   * For which main chat this turn, handed over by the front, is working: the files it makes are sent there too. Missing
   * if a person spoke in the thread.
   */
  chatOf(turn: Turn): ThreadRef | undefined {
    const first = this.#o.store.turn(turn.replyId);
    const task = first && this.#o.store.includes(first.id, RELAYED) && this.#o.tasks.at(first.threadKey);
    return task ? mainOf(task, first) : undefined;
  }

  get = (frontKey: string, id: number) => this.#o.tasks.get(frontKey, id);

  /** Which task a quoted message is about: its line in the main chat, or what the front said for it. */
  quoted(frontKey: string, message: HistoryMessage | undefined): Task | undefined {
    const { replies, store, tasks } = this.#o;
    if (!message) return undefined;
    const reply = replies.byMessage(message.id);
    const turn = reply === undefined ? undefined : store.turn(reply);
    const about = turn && store.turn(numberOf(turn, ASKED) ?? numberOf(turn, ENDED) ?? 0);
    const task = tasks.byMessage(message.id) ?? (about && tasks.at(about.threadKey));
    return task && samePlace(task.frontKey, frontKey) ? task : undefined;
  }

  /** The list for the front, oldest first. */
  catalog = (frontKey: string) => this.#o.view.catalog(frontKey);

  /** What changed in tasks since the front last ran. notice: which turn this one is about. */
  changes = (frontKey: string, fresh: boolean, notice?: Notice): Changes =>
    this.#changes.unseen(frontKey, fresh, notice?.round);

  /** Finds tasks of this chat by keyword, however old. */
  find = (frontKey: string, keyword: string | undefined, page: number): string =>
    this.#o.view.find(frontKey, keyword, page);

  /** Shows the front a task's full conclusion and which turns it has had; round: only that turn. */
  read = (frontKey: string, task: Task, round?: number): string =>
    round === undefined
      ? [this.#o.view.detail(task, frontKey, 'tasks'), this.#changes.past(frontKey, task)].filter(Boolean).join('\n')
      : this.#changes.read(frontKey, task, round);
}
