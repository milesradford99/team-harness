// What changed in tasks since the front last ran (D-69): compared turn by turn, not by a task's status.
// It covers what the front started, what people said directly in the thread, and what other tasks caused; the front
// gets it the next time it runs, is not woken for it, and does not mention it in the main chat.
// What it has seen is not given again, and of a change only the changed part; a new session starts from the present
// state and only gets again what was said in threads.
import { tr } from '../lang/index.ts';
import { stamp } from './context.ts';
import { inert, type RoundChange, type TaskRounds } from './front-prompt.ts';
import type { Replies } from './replies.ts';
import type { ReplyView } from './reply-view.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskBots } from './task-bots.ts';
import { LISTED_MS, lineOf, MAX_NEWS, MAX_SAID } from './task-status.ts';
import type { SeenRound, Task, TaskStore } from './task-store.ts';
import { botOfKey } from './thread-key.ts';
import { FORWARD, numberOf, PEER, RELAYED, RETRY, TASK } from './turn-kinds.ts';

/**
 * How many turns at most, so an old thread does not push aside what is being said now. For older ones it says which
 * tasks and how many turns each; read_task shows them.
 */
const MAX_ROUNDS = 10;
/**
 * How many of the original words per turn and how many characters each; a conclusion has at most MAX_SAID characters.
 */
const MAX_WORDS = 5;
const MAX_CHARS = 500;
/**
 * If it exceeds the limit by less than this, it is given in full: looking up those few characters would return the
 * whole text again, which is longer and takes a few more seconds.
 */
const SLACK = 100;
/** When looking at one task: how many recent turns are listed, and how many characters of the original words each. */
const MAX_PAST = 10;
const MAX_HEAD = 60;
/**
 * Not said in the thread: what the front started or forwarded, and clicks on Retry. Choosing an option to answer a
 * question counts as said.
 */
const NOT_HERE = [...RELAYED, RETRY];
/** How SQL writes "no limit". */
const ALL = -1;
const WORKING = tr`In progress`;

export interface TaskChangesOptions {
  tasks: TaskStore;
  store: SessionStore;
  replies: Replies;
  names: TaskBots;
}

/** Changes the front has not seen. seen: it has read them; make a note. */
export interface Changes extends TaskRounds {
  seen: () => void;
}

/** A turn as it is now. */
interface Now {
  id: number;
  task: Task;
  /** The front started or forwarded it, or another task caused it: a notice tells the front the result. */
  told: boolean;
  /** What people said directly in the thread. */
  said: Turn[];
  last: Turn;
  view: Readonly<ReplyView>;
  mark: SeenRound;
}

const clip = (text: string, max: number) =>
  text.length > max + SLACK
    ? `${text.slice(0, max)}… (${text.length - max} more characters, use read_task to see them)`
    : text;
const wordsOf = (turns: Turn[], max = Number.POSITIVE_INFINITY) =>
  turns.map((t) => `[${t.commander.name}] ${clip(t.prompt, max) || '(attachment)'}`);

export class TaskChanges {
  readonly #o: TaskChangesOptions;

  constructor(o: TaskChangesOptions) {
    this.#o = o;
  }

  /**
   * fresh: the front has a new session and remembers nothing it saw before. notice: which turn this is about; its
   * status and conclusion are in the notice.
   */
  unseen(frontKey: string, fresh: boolean, notice?: number): Changes {
    const { tasks } = this.#o;
    const now = this.#recent(frontKey);
    // A new session has no "before": the list has the present states, and results already told are in the recent chat.
    // What was said in threads is not, so it has to be given.
    const start = () => Object.fromEntries(now.filter((r) => r.told).map((r) => [r.id, { ...r.mark, words: 0 }]));
    if (fresh) tasks.see(frontKey, start());
    const known = tasks.seen(frontKey);
    const all = now.flatMap((r) => this.#change(frontKey, r, known[r.id], r.id === notice) ?? []);
    const rounds = all.slice(-MAX_ROUNDS);
    const earlier = Map.groupBy(all.slice(0, -MAX_ROUNDS), (r) => r.task);
    const read = new Set([...all.map((r) => r.id), notice]);
    const marks = now.filter((r) => read.has(r.id)).map((r) => [r.id, r.mark]);
    return {
      rounds,
      earlier: [...earlier].map(([task, of]) => ({ task, title: of[0]?.title ?? '', rounds: of.length })),
      seen: () => tasks.see(frontKey, { ...known, ...Object.fromEntries(marks) }),
    };
  }

  /** All original words and the full conclusion of a turn. viewer: which front is looking. */
  read(viewer: string, task: Task, id: number): string {
    const { tasks, replies } = this.#o;
    if (!tasks.rounds(task.threadKey).includes(id))
      throw new Error(
        `Task #${task.id} has no round ${id}. Use a round from <task_changes>, or one that read_task lists.`,
      );
    const { phase } = replies.view(id);
    const said = this.#words(task, [RETRY]).filter((t) => t.replyId === id);
    const answer = replies.concluded(id);
    return [
      `Status: ${this.#status(task, id)}`,
      `How it started: ${this.#from(viewer, task, id)}`,
      ...(said.length ? ['Messages:', ...wordsOf(said)] : []),
      ...(answer ? [phase === 'ended' ? 'Conclusion:' : 'Previous conclusion:', answer.slice(0, MAX_NEWS)] : []),
      ...(answer && answer.length > MAX_NEWS ? [`(${answer.length - MAX_NEWS} more characters not shown)`] : []),
    ].join('\n');
  }

  /**
   * Which turns a task has had, oldest first, for the front to choose one to read in full. With only one there is no
   * need for a list.
   */
  past(viewer: string, task: Task): string {
    const { tasks } = this.#o;
    const all = tasks.rounds(task.threadKey);
    if (all.length < 2) return '';
    const words = Map.groupBy(this.#words(task, [RETRY]), (t) => t.replyId);
    const lines = all.slice(-MAX_PAST).map((id) => {
      const [first] = words.get(id) ?? [];
      const head = first ? `: [${first.commander.name}] ${first.prompt.replace(/\s+/g, ' ').slice(0, MAX_HEAD)}` : '';
      const { at, ran } = tasks.times(id);
      const when = `${stamp(at)}${ran ? ` (last ran ${stamp(ran)})` : ''}`;
      return inert(`- round ${id}, ${when}, ${this.#from(viewer, task, id)}, ${this.#status(task, id)}${head}`);
    });
    const more =
      all.length > lines.length ? `The last ${lines.length} of ${all.length} rounds` : `All ${all.length} rounds`;
    return [`${more}; set round to read one in full:`, ...lines].join('\n');
  }

  /** Those with activity in the last few days, oldest first. */
  #recent(frontKey: string): Now[] {
    const { tasks, store, replies } = this.#o;
    const since = new Date(Date.now() - LISTED_MS);
    return tasks
      .recent(frontKey, since)
      .flatMap((task) => {
        const here = Map.groupBy(this.#words(task, NOT_HERE), (t) => t.replyId);
        return tasks.rounds(task.threadKey, since).map((id): Now => {
          const last = store.latest(id) as Turn;
          const said = here.get(id) ?? [];
          const mark = { turn: last.id, status: this.#status(task, id), words: said.length };
          return { id, task, told: store.includes(id, RELAYED), said, last, view: replies.view(id), mark };
        });
      })
      .sort((a, b) => a.last.id - b.last.id);
  }

  /** What changed compared with what it saw; missing if nothing did. */
  #change(viewer: string, now: Now, was: SeenRound | undefined, notice: boolean) {
    const { id, task, told, said, last, view, mark } = now;
    const working = mark.status === WORKING;
    // It may have run again with the same status (a check it waited for finished and it is waiting again), so look at
    // which turn is the last. What the front just started itself need not be reported as running.
    const moved = was ? was.status !== mark.status || (!working && was.turn !== mark.turn) : !working;
    const words = said.slice(was?.words ?? 0);
    if (!words.length && (notice || !moved)) return undefined;
    const omitted = words.length - MAX_WORDS;
    const again = !was || was.turn !== mark.turn || was.status === WORKING;
    const times = this.#o.tasks.times(id);
    const change: RoundChange = {
      ...{ id, task: task.id, title: task.title, ...times, from: this.#from(viewer, task, id) },
      // For an addition made while running, the time it was said.
      ...(words[0] ? { at: words[0].createdAt } : {}),
      words: [
        ...(omitted > 0 ? [`(${omitted} earlier messages, use read_task to see them)`] : []),
        ...wordsOf(words.slice(-MAX_WORDS), MAX_CHARS),
      ],
    };
    if (notice) return change;
    return {
      ...change,
      status: mark.status,
      ...(was && was.status !== mark.status ? { before: was.status } : {}),
      ...(moved && again && view.phase === 'ended' && view.answer ? { said: clip(view.answer, MAX_SAID) } : {}),
      ...(told && !working && view.ending.how !== 'stopped' ? { note: this.#delivery(viewer, last) } : {}),
    };
  }

  /** What people said in the task's thread, to whichever bot. */
  #words = (task: Task, except: string[]): Turn[] =>
    this.#o.tasks.threads(task.threadKey).flatMap((key) => this.#o.store.words(key, ALL, except));

  /**
   * A turn the front started has stopped, but the front did not learn it from a notice: whether the requester knows.
   */
  #delivery(viewer: string, last: Turn): string | undefined {
    const { tasks, store, replies, names } = this.#o;
    const id = tasks.noticeOf(last.id);
    const notice = id === undefined ? undefined : store.turn(id);
    if (!notice) return undefined;
    const waiting = notice.status === 'pending' || notice.status === 'running';
    const other = names.other(viewer, notice.threadKey);
    if (waiting)
      return other
        ? `the bot "${other}" will report the result later`
        : 'its notice is queued and will be given to you separately to report';
    if (replies.view(notice.replyId).quiet) return undefined;
    return other
      ? `the bot "${other}" has already reported the result in the chat, no need to repeat it`
      : 'the service has already posted the result in the chat as it is, no need to repeat it';
  }

  #from(viewer: string, task: Task, id: number): string {
    const { store, names } = this.#o;
    const who = (key: string) => {
      const other = names.other(viewer, key);
      // It goes into an attribute, where quotes are not kept.
      return other ? `the bot ${other}` : 'you';
    };
    if (store.includes(id, [TASK])) return `started by ${who(task.frontKey)}`;
    const by = store.includes(id, [FORWARD]) && store.relayed(task.threadKey, id);
    if (by) return `passed on by ${who(store.turn(numberOf(by, FORWARD) ?? 0)?.threadKey ?? task.frontKey)}`;
    if (store.includes(id, [PEER])) return 'message from another task';
    // Someone mentioned another bot in the task's thread: it is not the one running the task.
    const key = store.turn(id)?.threadKey ?? task.threadKey;
    return botOfKey(key) === botOfKey(task.threadKey)
      ? 'said directly in the thread'
      : `said to ${who(key)} in the thread`;
  }

  /**
   * The current step keeps changing and is in the list; here it only says it is running, or every time would count as a
   * change.
   */
  #status({ id, title }: Task, replyId: number): string {
    const v = this.#o.replies.view(replyId);
    if (v.phase === 'queued' || v.phase === 'working') return WORKING;
    const { status } = lineOf({ id, title, owner: '' }, v);
    return v.phase === 'ended' && v.ending.how === 'stopped' ? `${status} (by ${v.ending.by})` : status;
  }
}
