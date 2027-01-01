// Continuing a long conversation after the prompt cache has expired loads all of it again, so the service asks first
// (D-130): go on with the earlier conversation, or start a new one in the same thread and working directory.
// Checked in one place, before a turn starts, whatever started it. Whether the work was finished cannot be known from
// the records, so there are no exceptions; what was going on is only written on the card.
// The choice belongs to the conversation as it was when asked. Once the model answers again, it no longer counts: a
// retry before that does not ask twice, and the next long pause asks again.
import type { CardFeedback, ChannelAdapter, Identity, LastContext } from '../contracts/index.ts';
import { locale, tr } from '../lang/index.ts';
import type { Bots } from './bots.ts';
import { WAIT_DAYS, WAIT_MS } from './expiry.ts';
import { queuedCommand } from './notes.ts';
import type { Replies } from './replies.ts';
import { COLD, choosing, end, type ReplyView, type Wait } from './reply-view.ts';
import { sameOne } from './running.ts';
import type { SessionStore, Topic, Turn } from './store.ts';
import { COLD_MS } from './task-status.ts';
import { AGAIN, ANSWER, AUTOMATIC, PROXY, REDO, RESTART, RETRY } from './turn-kinds.ts';

/**
 * Guards against spending a large part of the quota on one sentence: shorter conversations cost little to load again,
 * and a question would be more trouble than it saves. Half of the largest default context window (D-106).
 */
const LONG = 200_000;
const HOUR_MS = 3600_000;

/** new: start over in the same thread; keep: go on with the earlier conversation. */
export type Talk = 'new' | 'keep';
/** What was chosen, by whom, and for the conversation as of which model request. */
export interface Chosen {
  talk: Talk;
  at: number;
  by: Identity;
}

const BUTTON = 'talk:';
export const talkOf = (button: string): Talk | undefined =>
  button === `${BUTTON}new` ? 'new' : button === `${BUTTON}keep` ? 'keep' : undefined;

/** Long, and not used for so long that the cache has expired. */
export const isCold = ({ tokens, at }: LastContext, now = Date.now()): boolean => tokens > LONG && now - at > COLD_MS;

/** The choice that still counts for this conversation. */
export const choiceFor = (chosen: Chosen | undefined, last: LastContext | undefined): Talk | undefined =>
  last && chosen?.at === last.at ? chosen?.talk : undefined;

/** These go on with something that stopped halfway, so how far it got may only be in the earlier conversation. */
const HALFWAY = [ANSWER, PROXY, REDO, RETRY, RESTART, AGAIN];
const isOneOf = (turn: Turn, kinds: string[]) => kinds.some((k) => turn.messageId.startsWith(k));

const short = new Intl.NumberFormat(locale, { notation: 'compact', maximumSignificantDigits: 2 });
const size = (tokens: number) => short.format(tokens).replace(/(\d)(\p{Script=Han})/u, '$1 $2');

function pause(ms: number): string {
  const hours = Math.floor(ms / HOUR_MS);
  if (hours >= 48) return tr`${Math.floor(hours / 24)} days`;
  return hours === 1 ? tr`an hour` : tr`${hours} hours`;
}

/** What the card asks. halfway is only mentioned: whether the earlier conversation is still needed is for people to say. */
export function question({ tokens, at }: LastContext, halfway: boolean, now = Date.now()): Wait {
  const buttons = [
    { label: tr`Start a new conversation`, value: `${BUTTON}new` },
    { label: tr`Continue the earlier one`, value: `${BUTTON}keep` },
  ];
  return {
    id: COLD,
    title: tr`Start a new conversation or continue the earlier one?`,
    lines: [
      tr`This task was idle for ${pause(now - at)}. Continuing the earlier conversation loads about ${size(tokens)} tokens again.`,
      tr`A new conversation keeps the files and the messages in this thread, but not the details of how the work was done.`,
      ...(halfway ? [tr`The last run stopped halfway, so some progress may only be in the earlier conversation.`] : []),
    ],
    at: now,
    here: { buttons, panels: [] },
  };
}

const withoutAsking = (v: ReplyView) => {
  v.waits = v.waits.filter((w) => w.id !== COLD);
};

export interface ColdTalkOptions {
  store: SessionStore;
  replies: Replies;
  bots: Bots;
  channel: ChannelAdapter;
  busy: (threadKey: string) => boolean;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
  remind: (replyId: number) => Promise<void>;
}

const no = (text: string): CardFeedback => ({ ok: false, text });

export class ColdTalk {
  readonly #o: ColdTalkOptions;

  constructor(o: ColdTalkOptions) {
    this.#o = o;
  }

  /** The long conversation this turn would load again, if its requester has not chosen yet. */
  asks(turn: Pick<Turn, 'threadKey' | 'thread' | 'commander'> & { id?: number }): LastContext | undefined {
    const { store, bots } = this.#o;
    const topic = store.topic(turn.threadKey);
    // The front has a session of its own that is replaced every day (D-69).
    if (!turn.thread.thread || !topic?.agentSessionId || !bots.serves(turn.thread)) return undefined;
    const executor = bots.of(turn);
    const last = executor.lastContext(topic.sessionKey);
    if (!last || !isCold(last)) return undefined;
    if (topic.chosen && choiceFor(topic.chosen, last) && sameOne(topic.chosen.by, turn.commander)) return undefined;
    // If it cannot be continued anyway, a new one starts without asking (turn-runner.ts).
    const usable =
      topic.agent === executor.agent && executor.transcript(topic.sessionKey, topic.agentSessionId) === 'ok';
    return usable ? last : undefined;
  }

  /** Before a turn starts: if the requester has to choose first, asks on the card and returns true. */
  hold(turn: Turn): boolean {
    const { store, replies, channel, follow } = this.#o;
    // Comparing notes uses sessions of its own.
    const last = queuedCommand(turn.prompt) ? undefined : this.asks(turn);
    if (!last) return false;
    const wait = question(last, isOneOf(turn, HALFWAY));
    store.setStatus(turn.id, 'held', wait.title);
    replies.update(turn.replyId, (v) => {
      withoutAsking(v);
      Object.assign(v, { phase: 'held', quiet: false, waits: [wait, ...v.waits] });
    });
    // They did not just say something here, so they would not see the card. Once it is there, they are mentioned below.
    const people = [`${turn.commander.channel}:${turn.commander.id}`];
    const mention = () => channel.send(turn.thread, tr`This needs you. See the card above`, people);
    if (isOneOf(turn, AUTOMATIC)) follow(replies.settled(turn.replyId).then(mention));
    return true;
  }

  /**
   * Someone chose. It uses the requester's quota and access, so only they can, and only for what they said themselves
   * (INV-03).
   */
  press(replyId: number, talk: Talk, by: Identity): CardFeedback {
    const { store, replies } = this.#o;
    const turn = store.latest(replyId);
    if (!turn || !choosing(replies.view(replyId))) return no(tr`This was already handled`);
    const { commander, threadKey } = turn;
    if (!sameOne(commander, by)) return no(tr`Only ${commander.name} can choose this`);
    const last = this.asks(turn);
    if (last) store.choose(threadKey, { talk, at: last.at, by: commander });
    this.#release(
      threadKey,
      talk === 'new'
        ? tr`${by.name} chose to start a new conversation.`
        : tr`${by.name} chose to continue the earlier conversation.`,
    );
    return { ok: true, text: tr`Continuing` };
  }

  /**
   * A turn in this thread ended. If the model answered, the conversation is in use again and continuing it costs little:
   * others who were asked about it have nothing left to choose.
   */
  settled(threadKey: string) {
    this.#release(threadKey, tr`The conversation is in use again, so there is nothing left to choose.`);
  }

  /** Continues those in this thread that no longer have to be asked, one after another. */
  #release(threadKey: string, news: string) {
    const { store, replies, busy, kick } = this.#o;
    const free = this.#waiting().filter((t) => t.threadKey === threadKey && !this.asks(t));
    for (const [i, t] of free.entries()) {
      store.setStatus(t.id, 'pending');
      replies.update(t.replyId, (v) => {
        withoutAsking(v);
        v.facts.push(news);
        Object.assign(v, { phase: i || busy(threadKey) ? 'queued' : 'working', now: tr`Continuing` });
      });
    }
    if (free.length) kick(threadKey);
  }

  #waiting = (): Turn[] => this.#o.store.withStatus('held').filter((t) => choosing(this.#o.replies.view(t.replyId)));

  /** Nobody chose for 7 days, as with approvals: it is not run. "Retry" puts the same turn back in the queue. */
  lapse() {
    const { store, replies, follow, remind } = this.#o;
    for (const { id, replyId } of this.#waiting()) {
      const asked = replies.view(replyId).waits.find((w) => w.id === COLD)?.at ?? Date.now();
      if (Date.now() - asked <= WAIT_MS) continue;
      const said = tr`Nobody chose for ${WAIT_DAYS} days, so the task was not run`;
      store.setStatus(id, 'rejected', said);
      replies.update(replyId, (v) => {
        withoutAsking(v);
        end(v, { how: 'ok' }, 0);
        v.lapsed = said;
      });
      follow(remind(replyId));
    }
  }
}

/** Told to the agent that starts over: the messages of the thread follow, and the files are still there. */
export const STARTED_OVER =
  '(Team Harness) This thread had a long earlier conversation, and the requester chose to start a new one. The working directory is unchanged, including changes that were not committed or pushed. Look at its state before you continue, so that nothing is done twice.';

/** Added if it can look things up there (past-reader.ts). */
export const LOOK_BACK =
  'For a detail that is in neither the messages nor the files, search the earlier conversation with read_past.';

/** Whether this turn starts over because the requester chose so. */
export const startsOver = (topic: Topic | undefined, last: LastContext | undefined): boolean =>
  choiceFor(topic?.chosen, last) === 'new';
