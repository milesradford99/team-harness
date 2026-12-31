// What the front and other tasks can see of a task (D-69): the original words, status, steps and conclusion, all
// visible to everyone in the thread; not how it works.

import { tr } from '../lang/index.ts';
import { inert, type TaskLine, tasksBlock } from './front-prompt.ts';
import { changeLink } from './headline.ts';
import type { Replies } from './replies.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskBots } from './task-bots.ts';
import { idleFor, LISTED_MS, lineOf, MAX_NEWS } from './task-status.ts';
import type { Task, TaskStore } from './task-store.ts';

/** How many tasks the list given at the start of a turn has; read_tasks shows the rest. */
const MAX_OTHERS = 10;
/** When looking at one task: how many of the original words and how many characters each. */
const MAX_WORDS = 5;
const MAX_CHARS = 1000;
/**
 * How many find_tasks lists at a time and how many characters of each conclusion: just enough to tell whether it is the
 * one.
 */
const PAGE = 20;
const MAX_HINT = 200;

export interface TaskViewOptions {
  tasks: TaskStore;
  store: SessionStore;
  replies: Replies;
  names: TaskBots;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

export class TaskView {
  readonly #o: TaskViewOptions;

  constructor(o: TaskViewOptions) {
    this.#o = o;
  }

  /** The recent tasks of this chat, oldest first. viewer: who is looking; those run by another bot say which. */
  list(viewer: Task): TaskLine[] {
    const recent = this.#o.tasks.recent(viewer.frontKey, new Date(Date.now() - LISTED_MS));
    return recent.reverse().flatMap((t) => this.#line(t, viewer.threadKey) ?? []);
  }

  /** Which task holds a pull request (D-110). Ones from other chats are not named. */
  nameFor = (threadKey: string, asker: Pick<Turn, 'threadKey'>): string | undefined => {
    const { tasks } = this.#o;
    const [its, mine] = [tasks.at(threadKey), tasks.at(asker.threadKey)];
    return its && mine && tasks.get(mine.frontKey, its.id) ? tr`task #${its.id} "${its.title}"` : undefined;
  };

  /**
   * The list the front gets every turn: names, statuses, number of turns and latest pull requests of recent tasks.
   * Changes come separately and conclusions are looked up with read_task, not sent every turn.
   */
  catalog(frontKey: string): { tasks: TaskLine[]; older: number } {
    const { tasks } = this.#o;
    const recent = tasks.recent(frontKey, new Date(Date.now() - LISTED_MS));
    const lines = recent.reverse().flatMap((t) => this.#entry(t, frontKey) ?? []);
    return { tasks: lines, older: tasks.all(frontKey).length - recent.length };
  }

  /**
   * All tasks of this chat, newest first; keyword is looked for in the name, the original words and the conclusion, and
   * words separated by spaces must all appear.
   */
  find(frontKey: string, keyword: string | undefined, page: number): string {
    const { tasks, store } = this.#o;
    const words = (keyword ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = tasks.all(frontKey).filter((t) => {
      if (!words.length) return true;
      const said = store.words(t.threadKey, -1).map((w) => w.prompt);
      const text = [t.title, ...said, ...this.#conclusions(t)].join('\n').toLowerCase();
      return words.every((w) => text.includes(w));
    });
    if (!hits.length)
      return keyword
        ? `No task has all of ${words.map((w) => `"${w}"`).join(', ')} in its name, messages or conclusions. Shorter words may work better.`
        : 'There are no tasks in this chat yet.';
    const pages = Math.ceil(hits.length / PAGE);
    const at = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
    const shown = hits.slice((at - 1) * PAGE, at * PAGE).flatMap((t) => {
      const said = this.#conclusion(t, MAX_HINT);
      const entry = this.#entry(t, frontKey);
      return entry ? [{ ...entry, ...(said ? { said } : {}) }] : [];
    });
    const more = at < pages ? `; for older ones, set page to ${at + 1}` : '';
    return `${tasksBlock(shown)}\n${hits.length} in total, page ${at} of ${pages}${more}.`;
  }

  /**
   * Tells a task at the start of every turn which other tasks there are and their status. Left out if there are none.
   */
  others(self: Task): string[] {
    const all = this.list(self).filter((t) => t.id !== self.id);
    if (!all.length) return [];
    const lines = all.slice(-MAX_OTHERS).map(({ steps: _, said: __, onComputer: ___, ...line }) => line);
    const more =
      all.length > lines.length
        ? [`(${all.length - lines.length} older ones are not listed; use read_tasks to see them)`]
        : [];
    return [tasksBlock(lines, 'other_tasks'), ...more];
  }

  /** The list read_tasks returns without a number. */
  overview(self: Task): string {
    const all = this.list(self).filter((t) => t.id !== self.id);
    return all.length ? tasksBlock(all, 'other_tasks') : 'There are no other recent tasks in this chat.';
  }

  /**
   * A task's original words, status, steps, what the service said, and the full conclusion: tasks see it with
   * read_tasks, the front with read_task.
   */
  detail(task: Task, viewer: string, tag = 'other_tasks'): string {
    const { store, replies } = this.#o;
    const line = this.#line(task, viewer, MAX_NEWS);
    const last = store.last(task.threadKey);
    if (!line || !last) return `Task #${task.id} has not started yet.`;
    const v = replies.view(last.replyId);
    const words = store.words(task.threadKey, MAX_WORDS);
    const watching = v.watching?.map((w) => `Waiting for: ${w.title}`) ?? [];
    const said = v.phase === 'ended' ? line.said : this.#conclusion(task, MAX_NEWS);
    const part = (title: string, lines: string[]) => (lines.length ? [`${title}:`, ...lines] : []);
    const body = [
      ...part(
        'What people asked it to do',
        words.map((t) => `[${t.commander.name}] ${clip(t.prompt, MAX_CHARS) || '(attachment)'}`),
      ),
      ...part('Steps', line.steps ?? []),
      ...part('Details', [...v.facts, ...watching]),
      ...part(v.phase === 'ended' ? 'Conclusion' : 'Previous conclusion', said ? [said] : []),
    ].join('\n');
    const { id, title, owner, bot, status } = line;
    // The tags are written by tasksBlock, which also breaks up any in the content.
    return tasksBlock([{ id, title, owner, bot, status, said: body }], tag);
  }

  /** An entry in the list. */
  #entry(task: Task, viewer: string): TaskLine | undefined {
    const { tasks } = this.#o;
    const line = this.#line(task, viewer);
    const rounds = tasks.rounds(task.threadKey);
    const latest = rounds.at(-1);
    if (!line || latest === undefined) return undefined;
    const { steps: _, said: __, ...rest } = line;
    const pr = this.#pr(task);
    const idle = idleFor(tasks.stoppedAt(task.threadKey));
    const more = { ...(idle ? { idle } : {}), ...(pr ? { pr } : {}) };
    return { ...rest, rounds: rounds.length, ...tasks.times(latest), ...more };
  }

  /**
   * The pull request most recently mentioned in the conclusions. If the last one mentions none, look further back:
   * later turns that only waited for checks or answered a question are still about the same one.
   */
  #pr(task: Task): string | undefined {
    const { store, replies } = this.#o;
    for (const id of store.asks(task.threadKey))
      for (const said of replies.answers(id)) {
        const link = changeLink(said);
        if (link) return link.url;
      }
    return undefined;
  }

  #line(task: Task, viewer: string, max?: number): TaskLine | undefined {
    const { store, replies, names } = this.#o;
    const last = store.last(task.threadKey);
    if (!last) return undefined;
    const bot = names.other(viewer, task.threadKey);
    const owner = store.first(task.threadKey)?.commander.name ?? '';
    const at = { id: task.id, title: task.title, owner, bot, ...(task.computer ? { onComputer: true } : {}) };
    const line = lineOf(at, replies.view(last.replyId), max);
    if (!line.said || !store.unasked(last.replyId)) return line;
    // The last turn only handled messages from other tasks: the conclusion people want is in the one before.
    const asked = this.#conclusion(task, max ?? line.said.length + MAX_CHARS);
    return asked ? { ...line, said: `${asked}\n\nAfter a message from another task:\n${line.said}` } : line;
  }

  /** The last conclusion about something a person asked for; undefined if there is none yet. */
  #conclusion(task: Task, max: number): string | undefined {
    const [said] = this.#conclusions(task);
    return said && clip(said, max);
  }

  /** The conclusions of each thing a person asked for, newest first. */
  #conclusions = (task: Task): string[] =>
    this.#o.store.asks(task.threadKey).flatMap((id) => this.#o.replies.concluded(id) ?? []);
}

/** If a task is not found, says which there are, so the agent can correct itself. */
export function unknownTask(id: unknown, known: TaskLine[]): Error {
  const list = known.map((t) => `#${t.id} "${inert(t.title)}"`).join(', ');
  return new Error(`There is no task #${id}. ${list ? `Existing tasks: ${list}` : 'There are no other tasks now'}.`);
}
