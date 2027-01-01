// The front (D-69): one for each private chat and for the main chat of each ordinary group; read-only, one message at a
// time. It answers by itself, or uses tools to hand the words to a task (tasks.ts);
// questions and results of tasks also come from it. The descriptions and prompts are in front-guide.ts and
// front-prompt.ts; this file handles how each turn starts, what the tools do, and what happens when it does not say
// something it should.
import type { ChannelAdapter, HistoryMessage, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import {
  COMPUTER_FIELD,
  FRONT_LIMIT_MS,
  FRONT_TOOLS,
  type FrontTool,
  frontGuide,
  SAYS,
  SILENT,
} from './front-guide.ts';
import type { FrontLookup } from './front-lookup.ts';
import { type FrontInput, messagePrompt, noticePrompt, quotedBlock } from './front-prompt.ts';
import { type RenewOptions, renewed } from './front-renew.ts';
import type { MyComputers } from './my-computers.ts';
import { queuedCommand, type TurnOutput } from './notes.ts';
import type { Replies } from './replies.ts';
import { end } from './reply-view.ts';
import type { Turn } from './store.ts';
import type { Notice } from './task-notices.ts';
import { unknownTask } from './task-view.ts';
import type { Origin, Tasks } from './tasks.ts';
import { AGAIN, ASKED, ENDED, numberOf, RESTART } from './turn-kinds.ts';
import type { Result } from './turn-progress.ts';
import type { TurnRunner } from './turn-runner.ts';
import type { Role } from './turn-setup.ts';

/** A task that is started brings along this many recent messages from the main chat. */
const MAX_CHAT = 20;
/** A task the service starts after a timeout takes its name from the beginning of the original words. */
const MAX_TITLE = 40;

export interface FrontOptions extends RenewOptions {
  channel: ChannelAdapter;
  replies: Replies;
  tasks: Tasks;
  runner: TurnRunner;
  computers: MyComputers;
  /** The tools the front uses to look things up. */
  lookup: FrontLookup;
  /** The service is shutting down. */
  stopping: () => boolean;
  /** How long a turn may take. */
  limitMs?: number | undefined;
}

/** A turn that is not in any thread; the front handles it. */
export const isFront = (turn: Pick<Turn, 'thread'>) => !turn.thread.thread;

/** One turn of the front: whose words or which task's notice it is about, and what was done. */
interface FrontTurn {
  turn: Turn;
  /**
   * What the person said. For a task's notice, what the requester said when they handed the task over, and who they are
   * (INV-14).
   */
  said: Turn;
  /** The notice from a task; missing if a person is speaking. */
  notice?: Notice;
  /** What was done, used if it says nothing itself. */
  did: string[];
  /** The changes in tasks given to this turn; it has read them. */
  seen?: () => void;
  /** It already answered the task's question, so the requester need not be asked. */
  answered?: true;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const titleOf = (text: string) => clip(text.replace(/\s+/g, ' ').trim(), MAX_TITLE) || tr`Handle the attachment`;

export class Front {
  readonly #o: FrontOptions;

  constructor(o: FrontOptions) {
    this.#o = o;
  }

  renewed = (turn: Turn): Turn => renewed(this.#o, turn, this.#guide(turn));

  async run(turn: Turn, signal: AbortSignal, out: TurnOutput): Promise<Result> {
    const { store, replies } = this.#o;
    const said = store.turn(turn.replyId) ?? turn;
    if (numberOf(said, ASKED) !== undefined || numberOf(said, ENDED) !== undefined)
      return this.#relay(turn, said, signal);
    const f: FrontTurn = { turn, said, did: [] };
    replies.update(turn.replyId, { quiet: false });
    // Comparing a note or writing it into a rule needs several sessions and takes long, so it is started as a task
    // right away.
    if (queuedCommand(said.prompt)) await this.#start(f, said.prompt);
    else {
      const result = await this.#think(f, signal);
      if (result === 'late') await this.#late(f, out);
      else if (result.how !== 'ok') return result;
    }
    if (!replies.view(turn.replyId).answer) out.answer(f.did.join('\n') || tr`There was nothing to do.`);
    return { how: 'ok' };
  }

  /**
   * A notice from a task: the front tells the requester. If it fails, times out or says nothing, the service sends it
   * as it is; results must always arrive.
   */
  async #relay(turn: Turn, said: Turn, signal: AbortSignal): Promise<Result> {
    const { tasks, replies, log, stopping } = this.#o;
    const notice = tasks.notice(said);
    // While it was queued, the requester answered themselves, or the task continued.
    if (!notice) return { how: 'ok' };
    const f: FrontTurn = { turn, said, notice, did: [] };
    const broke = (e: Error): Result => ({ how: 'failed', said: tr`The task failed`, error: e.message });
    const result = notice.tired ? 'late' : await this.#think(f, signal).catch(broke);
    const failed = result === 'late' || result.how !== 'ok';
    // The service is shutting down: the record stays as running and starts over next time.
    if (failed && !notice.tired && stopping()) return broke(new Error(tr`The service is shutting down`));
    const { answer } = replies.view(turn.replyId);
    const spoke = !failed && !!answer;
    if (!spoke && (f.answered || (!failed && notice.optional))) return { how: 'ok' };
    if (!spoke)
      log(
        tr`Turn ${turn.id} of the front did not pass on the message from task #${notice.task.id}; the service sent it directly`,
        'warn',
      );
    const { commander, thread } = turn;
    replies.update(turn.replyId, (v) => {
      v.answer = spoke ? answer : notice.plain;
      v.about = { task: notice.task.title, thread: notice.thread };
      // In a private chat a new message notifies people anyway.
      if (!thread.private) v.at = [`${commander.channel}:${commander.id}`];
      v.quiet = false;
      if (notice.questions) v.offers = true;
      end(v, { how: 'ok' }, 0);
    });
    return { how: 'ok' };
  }

  /** One turn of the front's thinking; returns late if it takes too long. */
  async #think(f: FrontTurn, signal: AbortSignal): Promise<Result | 'late'> {
    const { runner, limitMs = FRONT_LIMIT_MS } = this.#o;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), limitMs).unref();
    const stop = AbortSignal.any([signal, limit.signal]);
    try {
      const result = await runner.run(f.turn, f.said.prompt, stop, this.#role(f, stop));
      if (limit.signal.aborted && !signal.aborted) return 'late';
      // If it failed it may not have read them, so they are given again next turn: better twice than never.
      if (result.how === 'ok' && !signal.aborted) f.seen?.();
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Every timeout is a misjudgment: something that should have become a task right away. It is logged to improve the
   * prompt; the original words become a task, so people behind it are not held up.
   */
  async #late(f: FrontTurn, out: TurnOutput) {
    const { log, replies, limitMs = FRONT_LIMIT_MS } = this.#o;
    const note = f.did.length ? '' : tr`, turned into a task`;
    log(
      tr`Turn ${f.turn.id} of the front did not finish within ${limitMs / 1000} seconds${note}: ${clip(f.said.prompt, 80)}`,
      'warn',
    );
    replies.update(f.turn.replyId, { answer: '', writing: '' });
    if (f.did.length) return;
    await this.#start(f, titleOf(f.said.prompt));
    out.answer(tr`This takes longer, so it now runs as a background task. The result will be posted here.`);
  }

  #guide = (turn: Turn) =>
    frontGuide(!!turn.thread.private, this.#o.computers.use(turn), this.#o.lookup.looksBack(turn));

  #role(f: FrontTurn, signal: AbortSignal): Role {
    const { turn } = f;
    return {
      guide: this.#guide(turn),
      tools: this.#tools(f, signal),
      prompt: (i) => this.#prompt(f, i),
      ...SAYS,
      also: f.said.brief.quoted ? [f.said.brief.quoted] : [],
    };
  }

  #prompt(f: FrontTurn, i: Omit<FrontInput, 'tasks' | 'computers'>): string {
    const { tasks, computers, lookup } = this.#o;
    const { turn, said } = f;
    const changes = tasks.changes(turn.threadKey, !!i.fresh, f.notice);
    f.seen = changes.seen;
    const input: FrontInput = {
      ...{ ...i, ...tasks.catalog(turn.threadKey), changes },
      ...{ looksBack: lookup.looksBack(turn), computers: computers.list(turn, said.commander) },
    };
    if (f.notice) return noticePrompt(input, f.notice, said.prompt);
    const { quoted } = said.brief;
    const why = turn.messageId.startsWith(RESTART)
      ? 'The service restarted'
      : numberOf(turn, AGAIN) !== undefined &&
        'The network line or the model service was down, or the account ran out of quota';
    return messagePrompt(input, {
      id: said.messageId,
      from: said.commander,
      text: said.prompt,
      quoted: quotedBlock(quoted, i.files, tasks.quoted(turn.threadKey, quoted)),
      ...(why
        ? {
            before: `(Team Harness) ${why}, and the last round was interrupted halfway. Tasks already started are in <tasks>; do not start them again.`,
          }
        : {}),
    });
  }

  #tools(f: FrontTurn, signal: AbortSignal): TurnTool[] {
    const { tasks, computers, lookup } = this.#o;
    const { turn, said, notice } = f;
    const asked = notice?.questions ? numberOf(said, ASKED) : undefined;
    const find = (id: unknown) => {
      const task = tasks.get(turn.threadKey, Number(id));
      if (task) return task;
      throw unknownTask(id, tasks.catalog(turn.threadKey).tasks);
    };
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const calls: Record<FrontTool, TurnTool['call']> = {
      start_task: async ({ title, note, computer: name }) => {
        const computer = text(name);
        const on = computer && computers.pick(turn, said.commander, computer);
        return this.#start(f, String(title), text(note), on);
      },
      send_to_task: async ({ task: id, note }) => {
        const task = find(id);
        // Nobody is speaking. Forwarding it would make it the requester's own words (INV-15).
        if (asked !== undefined)
          throw new Error(
            'This is a question from a task, not something the user said. If something clearly settles it, use answer_task; if not, ask the requester in your reply.',
          );
        const result = await tasks.forward(await this.#origin(f), task, text(note));
        f.did.push(tr`Passed on to the task "${task.title}".`);
        return result;
      },
      stop_task: async ({ task: id }) => {
        const task = find(id);
        // The thread will say who stopped it; if nobody asked for it, it cannot name them.
        if (notice) throw new Error('This is a notice from the service. Nobody asked for the task to stop.');
        const result = tasks.stop(task, said.commander);
        f.did.push(tr`The task "${task.title}": ${result.replace(/^#\d+ |#\d+/, '')}`);
        return result;
      },
      answer_task: async ({ answer, basis }) => {
        if (asked === undefined)
          throw new Error(
            'You are not handling a <task_question>. The user said this themselves, so pass it to the task with send_to_task.',
          );
        if (notice?.mustAsk) throw new Error(`Ask the requester in your reply this time: ${notice.mustAsk}.`);
        f.answered = true;
        if (!tasks.answer(asked, String(answer), String(basis)))
          return 'The requester has already answered it themselves. Nothing more is needed.';
        return `Passed to the task, which will continue. Now reply ${SILENT}.`;
      },
    };
    const own: TurnTool[] = [
      ...Object.entries(FRONT_TOOLS).map(([name, t]) => ({ name, ...t, call: calls[name as FrontTool] })),
      ...lookup.tools(turn, find, signal),
    ];
    if (!computers.offered(turn)) return own;
    const fields = (t: TurnTool) => (t.name === 'start_task' ? { ...t.input, computer: COMPUTER_FIELD } : t.input);
    return [
      ...own.map((t) => ({ ...t, input: fields(t) })),
      ...computers.tools(turn, said.commander, !notice, (what) => f.did.push(what)),
    ];
  }

  async #start(f: FrontTurn, title: string, note?: string, computer?: string): Promise<string> {
    const task = await this.#o.tasks.start(await this.#origin(f), title.trim(), note, computer);
    f.did.push(tr`Started: ${task.title}.`);
    return `Started task #${task.id}. It runs in the background, and you will be notified of questions and results. Now tell the user in a sentence or two what you understood the job to be.`;
  }

  /** The last few messages in the main chat before this one; the bot's replies are replaced with what it said then. */
  async #origin({ turn, said }: FrontTurn): Promise<Origin> {
    const { channel, replies } = this.#o;
    const none = { messages: [] as HistoryMessage[], omitted: 0 };
    const page = await channel.history(turn.thread, undefined).catch(() => none);
    const at = page.messages.findIndex((m) => m.id === said.messageId);
    const before = at < 0 ? page.messages : page.messages.slice(0, at);
    const all = replies.recall(before);
    const chat = all.slice(-MAX_CHAT);
    const earlier = page.omitted || all.length > chat.length ? chat[0]?.at : undefined;
    const [quoted] = said.brief.quoted ? replies.recall([said.brief.quoted]) : [];
    return { turn, chat, earlier, said: quoted ? { ...said, brief: { quoted } } : said };
  }
}
