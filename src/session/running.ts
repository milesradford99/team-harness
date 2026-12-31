// The turn running in a thread (D-70): how it is stopped; what the requester adds goes to it, with later progress on a
// new card below those words; others' messages queue, with the reason on the card.
// Additions are first stored and queued as usual and only join this turn once the agent has read them. If there was no
// time, or the service crashes, they are still in the queue and not lost.
import { randomUUID } from 'node:crypto';
import type { Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Attachments } from './attachments.ts';
import type { Bots } from './bots.ts';
import { filesIn, withBrief } from './front-prompt.ts';
import { queuedCommand } from './notes.ts';
import type { Replies } from './replies.ts';
import type { SessionStore, Turn } from './store.ts';
import { numberOf, SCHEDULE, unattended } from './turn-kinds.ts';

/** Something the requester added. sent: handed to the executor, recognized by id once it is read. */
interface Extra {
  id: string;
  turn: Turn;
  sent: boolean;
  heard: boolean;
}

export interface Current {
  turn: Turn;
  stop: AbortController;
  /** Who stopped it. */
  by?: Identity;
  /** It had already answered when stopped and was only waiting for background jobs: counts as done, not as stopped. */
  answered?: boolean;
  /** The agent is listening, so additions can be handed to it. */
  listening: boolean;
  extras: Extra[];
}

export interface RunningOptions {
  store: SessionStore;
  replies: Replies;
  bots: Bots;
  attachments: Attachments;
  follow: (p: Promise<unknown>) => void;
}

export const sameOne = (a: Identity, b: Identity) => a.channel === b.channel && a.id === b.id;

const MISSED = tr`This addition came too late for the task and is handled separately below.`;
const ALONE = tr`The previous task has ended; this addition is handled separately.`;

export class Running {
  readonly #o: RunningOptions;
  /** By thread: a thread has only one turn at a time. */
  readonly #now = new Map<string, Current>();

  constructor(o: RunningOptions) {
    this.#o = o;
  }

  start(turn: Turn): Current {
    const current: Current = { turn, stop: new AbortController(), listening: false, extras: [] };
    this.#now.set(turn.threadKey, current);
    // Additions from before a restart that were not read also go to the turn that continues. One without a card of its
    // own was not treated as queued at the time.
    for (const t of this.#o.store.pending(turn.threadKey)) {
      const own = !!turn.thread.thread && t.replyId === t.id && !unattended(t);
      const added = own && this.#o.replies.view(t.id).phase === 'working';
      if (added && !this.#scheduled(turn) && sameOne(t.commander, turn.commander)) this.#add(current, t);
    }
    this.#queueMoved(current);
    return current;
  }

  #scheduled = (turn: Turn): boolean => {
    const first = this.#o.store.turn(turn.replyId);
    return !!first && numberOf(first, SCHEDULE) !== undefined;
  };

  /** The turn that is running in this thread and has not been told to stop. */
  at(threadKey: string): Current | undefined {
    const current = this.#now.get(threadKey);
    return current?.stop.signal.aborted ? undefined : current;
  }

  /** Stops the running turn of this request; returns false if none is running. */
  abort(replyId: number, by: Identity): boolean {
    const current = [...this.#now.values()].find((c) => c.turn.replyId === replyId);
    if (!current) return false;
    current.by ??= by;
    current.answered ??= !!this.#o.replies.view(replyId).background?.length;
    current.stop.abort();
    return true;
  }

  /**
   * A command came while the thread is busy and is already queued. Returns whether it was handed to the running turn.
   */
  arrived(threadKey: string, id: number): boolean {
    const { store, replies } = this.#o;
    const turn = store.turn(id) as Turn;
    const current = this.#now.get(threadKey);
    // Only the requester's own words may go to a running turn: it uses the requester's access (INV-14). Note commands
    // run on their own and are not meant for the agent.
    // The front handles one message at a time, so a task it starts can tell which words were the original (D-69).
    // Nothing joins a scheduled task's own turn either: the access granted to the task would then apply to these words
    // (D-103).
    const scheduled = current && this.#scheduled(current.turn);
    const mine = current && !scheduled && turn.thread.thread && sameOne(current.turn.commander, turn.commander);
    if (!mine || current.stop.signal.aborted || queuedCommand(turn.prompt)) {
      replies.update(id, { phase: 'queued', front: !turn.thread.thread });
      if (current) this.#queueMoved(current);
      return false;
    }
    replies.below(current.turn.replyId);
    this.#add(current, turn);
    return true;
  }

  #add(current: Current, turn: Turn) {
    const extra = { id: randomUUID(), turn, sent: false, heard: false };
    current.extras.push(extra);
    this.#o.replies.update(current.turn.replyId, { unread: true, background: [] }, true);
    if (current.listening) this.#o.follow(this.#pass(current, extra));
  }

  /** The agent is listening: hands over what was added while preparing. */
  listening(turn: Turn) {
    const current = this.#now.get(turn.threadKey);
    if (!current) return;
    current.listening = true;
    for (const e of current.extras) if (!e.sent) this.#o.follow(this.#pass(current, e));
  }

  /** Fetches the attachments first, then hands the words to the executor. */
  async #pass(current: Current, extra: Extra) {
    const { bots, attachments, replies, store } = this.#o;
    const { turn } = extra;
    const { sessionKey, replyId, commander } = current.turn;
    extra.sent = true;
    // One that was forwarded brings along what was said in the main chat since last time (D-69). How to page back was
    // explained when the turn started.
    const { earlier: _, ...brief } = store.freshBrief(turn);
    const messages = [{ id: turn.messageId, attachments: turn.attachments }, ...filesIn(brief)];
    const got = await attachments.bring(current.turn, messages, current.stop.signal);
    if (this.#now.get(turn.threadKey) !== current) return;
    if (got.facts.length) replies.update(replyId, (v) => v.facts.push(...got.facts));
    const said = [turn.prompt, ...(got.lines.get(turn.messageId) ?? [])].join('\n');
    const text = withBrief(brief, got.lines, said);
    const head = `(Team Harness) ${commander.name} added this while the task is running. Do it together with the original command, and cover it in your final answer:`;
    bots.of(current.turn).interject(sessionKey, { id: extra.id, text: `${head}\n${text}` });
  }

  /** The agent has read it: it no longer becomes a turn of its own. */
  heard(turn: Turn, id: string) {
    const { extras = [] } = this.#now.get(turn.threadKey) ?? {};
    const extra = extras.find((e) => e.id === id);
    if (!extra) return;
    extra.heard = true;
    this.#o.store.join(extra.turn.id, turn.replyId);
    this.#o.replies.update(turn.replyId, { unread: extras.some((e) => !e.heard) });
  }

  /** The turn has ended. Additions it did not read stay in the queue and run on their own; both cards say so. */
  finish({ turn, extras }: Current) {
    const { replies } = this.#o;
    if (!this.#now.delete(turn.threadKey)) return;
    const left = extras.filter((e) => !e.heard);
    if (left.length) replies.update(turn.replyId, (v) => void v.facts.push(MISSED));
    for (const e of left) replies.update(e.turn.id, { phase: 'queued', facts: [ALONE] });
  }

  /** Whose task is running and how many are ahead, written on every queued card. */
  #queueMoved({ turn: { threadKey, commander } }: Current) {
    const { store, replies } = this.#o;
    for (const [i, t] of store.pending(threadKey).entries()) {
      if (replies.view(t.replyId).phase !== 'queued') continue;
      const behind = { name: commander.name, own: sameOne(commander, t.commander), ahead: i + 1 };
      replies.update(t.replyId, { behind });
    }
  }
}
