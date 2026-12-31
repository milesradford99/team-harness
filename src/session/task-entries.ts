// A task's line in the main chat (D-69): its name and status, which opens its thread. Only updated when the status
// changes; progress and results are not written here.
import type { Card, ChannelAdapter, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Replies } from './replies.ts';
import type { SessionStore } from './store.ts';
import { stateOf } from './task-status.ts';
import type { Task, TaskStore } from './task-store.ts';

export interface TaskEntriesOptions {
  tasks: TaskStore;
  store: SessionStore;
  channel: ChannelAdapter;
  replies: Replies;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

type What = Pick<Card, 'tone' | 'title'> & { id: number; name: string; topic?: ThreadRef | undefined };

const cardOf = ({ id, name, topic, tone, title }: What): Card => ({
  ...{ id: `task:${id}`, chat: true, task: name, tone, title },
  ...{ lines: [], panels: [], buttons: [] },
  ...(topic ? { about: topic } : {}),
});

export class TaskEntries {
  readonly #o: TaskEntriesOptions;
  /** Each line is updated one at a time, in order. */
  readonly #last = new Map<number, Promise<void>>();

  constructor(o: TaskEntriesOptions) {
    this.#o = o;
  }

  /** A thread has to be opened below a message, so this line is sent first. */
  open = (main: ThreadRef, id: number, name: string) =>
    this.#o.channel.show(main, cardOf({ id, name, tone: 'working', title: tr`Starting now` }));

  failed = (main: ThreadRef, id: number, name: string, ref: string) =>
    this.#o.channel.show(main, cardOf({ id, name, tone: 'failed', title: tr`Could not start` }), ref);

  /**
   * Updated when the status changes. It looks again just before sending, so of several changes only the last is sent.
   */
  refresh({ id }: Task, main: ThreadRef) {
    const before = this.#last.get(id) ?? Promise.resolve();
    const run = before
      .then(() => this.#show(id, main))
      .catch((e: Error) => this.#o.log(tr`Cannot update the status of task ${id}: ${e.message}`))
      .finally(() => {
        if (this.#last.get(id) === run) this.#last.delete(id);
      });
    this.#last.set(id, run);
    this.#o.follow(run);
  }

  async #show(id: number, main: ThreadRef) {
    const { tasks, store, channel, replies } = this.#o;
    const task = tasks.byId(id);
    const last = task && store.last(task.threadKey);
    if (!task?.ref || !last) return;
    const { word, tone } = stateOf(replies.view(last.replyId));
    if (word === task.shown) return;
    await channel.show(main, cardOf({ id, name: task.title, topic: last.thread, tone, title: word }), task.ref);
    tasks.show(id, word);
  }
}
