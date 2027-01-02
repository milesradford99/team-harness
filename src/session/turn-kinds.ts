// How a turn started is written at the beginning of its message id; if a person's words started it, it is the channel's
// message id without a prefix.
// Turns that continue stay with the original request (replyId), so how a request started is seen from its first turn.
import type { Turn } from './store.ts';

/** Started by itself after an approval, followed by the request's number. */
export const REDO = 'approval:';
/** Someone clicked "Retry" or "Continue", followed by the previous turn. */
export const RETRY = 'retry:';
/** An option was clicked to answer the agent's question, followed by the turn that asked. */
export const ANSWER = 'answer:';
/** A result arrived, followed by the number of the wait (D-70). */
export const WAKE = 'wake:';
/** Continues after a restart, followed by the interrupted turn. It goes before other commands in the same thread. */
export const RESTART = 'restart:';
/**
 * Retries by itself after the network line or the model service was interrupted, followed by the failed turn
 * (retries.ts).
 */
export const AGAIN = 'again:';
/** The first turn of a task the front started, followed by the task number (D-69). */
export const TASK = 'task:';
/** The agent asked to use the requester's computer in this thread, followed by the turn that asked (D-134). */
export const COMPUTER = 'computer:';
/**
 * Said on the task page, followed by the number of that operation. A person did speak, but the page is easier to get
 * into than their chat account (D-134).
 */
export const PAGE = 'page:';
/** Words the front forwarded to a task, followed by the front's turn. */
export const FORWARD = 'forward:';
/** The front answered the task's question, followed by the turn that asked. */
export const PROXY = 'proxy:';
/** Another task sent a message and this one runs another turn for it, followed by the number of the message (D-69). */
export const PEER = 'peer:';
/**
 * A run of a scheduled task, followed by the number of the run (D-101). The requester confirmed the content, but nobody
 * is speaking at this moment.
 */
export const SCHEDULE = 'schedule:';
/**
 * Tells the front that a task is asking something or has stopped (finished, failed, waiting for someone). Followed by
 * the task's turn, plus `:wait` if it is waiting for someone.
 */
export const ASKED = 'asked:';
export const ENDED = 'ended:';

/** Started by themselves, without anyone speaking or clicking. They do not count as the requester speaking again. */
export const AUTOMATIC = [REDO, COMPUTER, WAKE, RESTART, AGAIN, PROXY, PEER, SCHEDULE, ASKED, ENDED];

/**
 * Nobody is present when it starts: whether the requester still may has to be checked again (INV-14). One that redoes
 * work after an approval does not count, as someone just clicked.
 */
export const unattended = ({ messageId }: Pick<Turn, 'messageId'>) =>
  [WAKE, RESTART, AGAIN, PROXY, PEER, SCHEDULE, ASKED, ENDED].some((k) => messageId.startsWith(k));

/**
 * For these, the front speaks in the main chat: tasks the front started or forwarded to, messages from other tasks, and
 * tasks' notices to the front. Not when a person spoke in the thread.
 */
export const RELAYED = [TASK, FORWARD, PEER, ASKED, ENDED];

/** The number after the prefix; undefined if it is not this kind. */
export const numberOf = (turn: Pick<Turn, 'messageId'>, kind: string): number | undefined =>
  turn.messageId.startsWith(kind) ? Number.parseInt(turn.messageId.slice(kind.length), 10) : undefined;
