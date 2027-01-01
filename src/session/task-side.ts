// How a task's turn differs from an ordinary thread (D-69): an extra description, three tools, and at the start the
// state of other tasks and the messages they sent.
// The texts are in task-guide.ts. Only for tasks the front started, not for threads in topic groups.
import type { DatabaseSync } from 'node:sqlite';
import type { ChannelAdapter, TurnTool } from '../contracts/index.ts';
import type { Attachments } from './attachments.ts';
import type { Bots } from './bots.ts';
import { ChatReader } from './chat-reader.ts';
import type { ColdTalk } from './cold-talk.ts';
import { MailStore } from './mail-store.ts';
import type { Replies } from './replies.ts';
import type { Running } from './running.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskBots } from './task-bots.ts';
import { TASK_TOOLS, type TaskTool, taskGuide } from './task-guide.ts';
import { TaskMail } from './task-mail.ts';
import { mainOf } from './task-notices.ts';
import type { Task, TaskStore } from './task-store.ts';
import { type TaskView, unknownTask } from './task-view.ts';

export interface TaskSideOptions {
  db: DatabaseSync;
  tasks: TaskStore;
  view: TaskView;
  store: SessionStore;
  replies: Replies;
  channel: ChannelAdapter;
  bots: Bots;
  names: TaskBots;
  cold: Pick<ColdTalk, 'asks'>;
  attachments: Attachments;
  running: Running;
  /** This group can read sensitive repositories. */
  sensitive: (turn: Turn) => boolean;
  kick: (threadKey: string) => void;
  log: (msg: string) => void;
}

/** What this turn gets in addition. */
export interface Extra {
  guide: string;
  tools: TurnTool[];
  /** Can page back through the main chat. */
  looksBack: boolean;
  /** Placed before the command: the state of other tasks and the messages they sent. */
  before: () => string[];
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export class TaskSide {
  readonly #o: TaskSideOptions;
  readonly #chat: ChatReader;
  readonly mail: TaskMail;

  constructor(o: TaskSideOptions) {
    this.#o = o;
    this.#chat = new ChatReader(o);
    this.mail = new TaskMail({ ...o, mail: new MailStore(o.db) });
  }

  /** Missing if the front did not start it. */
  extra(turn: Turn, signal: AbortSignal): Extra | undefined {
    const { tasks, view, sensitive } = this.#o;
    const task = tasks.at(turn.threadKey);
    if (!task) return undefined;
    // In a group that can read sensitive repositories, the chat history may be hidden from new members, so nobody can
    // have a task dig it up.
    const looksBack = !sensitive(turn);
    return {
      looksBack,
      guide: taskGuide(looksBack),
      tools: this.#tools(turn, task, signal).filter((t) => looksBack || t.name !== 'read_chat'),
      before: () => [...view.others(task), ...this.mail.take(turn)],
    };
  }

  #tools(turn: Turn, self: Task, signal: AbortSignal): TurnTool[] {
    const { tasks, view, attachments } = this.#o;
    const find = (id: unknown) => {
      const task = tasks.get(self.frontKey, Number(id));
      if (task) return task;
      throw unknownTask(
        id,
        view.list(self).filter((t) => t.id !== self.id),
      );
    };
    const calls: Record<TaskTool, TurnTool['call']> = {
      read_chat: ({ keyword, before }) =>
        this.#chat.read(mainOf(self, turn), text(keyword), text(before), async (messages) => {
          return (await attachments.bring(turn, messages, signal)).lines;
        }),
      read_tasks: async ({ task }) =>
        task === undefined ? view.overview(self) : view.detail(find(task), self.threadKey),
      message_task: async ({ task, message }) => {
        const body = text(message);
        if (!body) throw new Error('message is empty.');
        return this.mail.send(turn, self, find(task), body);
      },
    };
    return Object.entries(TASK_TOOLS).map(([name, t]) => ({ name, ...t, call: calls[name as TaskTool] }));
  }
}
