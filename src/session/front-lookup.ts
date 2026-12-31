// What the front looks up by itself (D-69): the full text of a task or one of its turns, older tasks that are not in
// the list, and older chat messages. Each turn only gets the list and the changes; the rest is fetched with these.
// The tool descriptions are in front-guide.ts.
import type { ChannelAdapter, TurnTool } from '../contracts/index.ts';
import type { Attachments } from './attachments.ts';
import { ChatReader } from './chat-reader.ts';
import { LOOKUP_TOOLS, type LookupTool } from './front-guide.ts';
import type { Replies } from './replies.ts';
import type { Turn } from './store.ts';
import type { Task } from './task-store.ts';
import type { Tasks } from './tasks.ts';

export interface FrontLookupOptions {
  tasks: Tasks;
  channel: ChannelAdapter;
  replies: Replies;
  attachments: Attachments;
  /**
   * This group can read sensitive repositories: earlier chats and tasks may be hidden from new members, so nobody can
   * have the front dig them up.
   */
  sensitive: (turn: Turn) => boolean;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export class FrontLookup {
  readonly #o: FrontLookupOptions;
  readonly #chat: ChatReader;

  constructor(o: FrontLookupOptions) {
    this.#o = o;
    this.#chat = new ChatReader(o);
  }

  looksBack = (turn: Turn): boolean => !this.#o.sensitive(turn);

  /** find: finds a task of this chat by number; if there is none, says which ones exist. */
  tools(turn: Turn, find: (id: unknown) => Task, signal: AbortSignal): TurnTool[] {
    const { tasks, attachments } = this.#o;
    const calls: Record<LookupTool, TurnTool['call']> = {
      read_task: async ({ task, round }) =>
        tasks.read(turn.threadKey, find(task), round === undefined ? undefined : Number(round)),
      find_tasks: async ({ keyword, page }) => tasks.find(turn.threadKey, text(keyword), Number(page ?? 1)),
      read_chat: ({ keyword, before }) =>
        this.#chat.read(turn.thread, text(keyword), text(before), async (messages) => {
          return (await attachments.bring(turn, messages, signal)).lines;
        }),
    };
    return Object.entries(LOOKUP_TOOLS)
      .map(([name, t]) => ({ name, ...t, call: calls[name as LookupTool] }))
      .filter((t) => t.name === 'read_task' || this.looksBack(turn));
  }
}
