// After the service restarts, an interrupted task continues once by itself: the same requester, the same card, without
// one-time approvals (INV-03, INV-08).
// If that turn is interrupted too, it stops and waits for the requester to click "Retry", in case the task itself is
// what brings the service down.
// Normal stops (an admin restarting after a configuration change, an update) do not count: however many changes and
// restarts there are, the task continues every time (D-89).

import { tr } from '../lang/index.ts';
import type { TopicLocks } from './lock.ts';
import type { Replies } from './replies.ts';
import { end } from './reply-view.ts';
import { PAUSED, type SessionStore, type Turn } from './store.ts';
import { ASKED, ENDED, numberOf, REDO, RESTART } from './turn-kinds.ts';

const DAY_MS = 24 * 3600_000;
const RESUMED = tr`The service restarted; the task continued automatically.`;

const isRestart = (turn: Turn) => turn.messageId.startsWith(RESTART);

/** Why it cannot continue by itself; used as the card's title. */
function blocked(turn: Turn): string | undefined {
  if (isRestart(turn) && !turn.paused) return tr`The service restarted again and the task was interrupted`;
  // After a long downtime a person decides whether to go on, the same as for tasks waiting for a group to be enabled.
  if (Date.now() - turn.createdAt > DAY_MS)
    return tr`The service restarted and the task was interrupted (it was requested more than 24 hours ago, so it was not continued)`;
  return undefined;
}

/**
 * The service stopped in the middle of this turn and its processes were cleaned up: continue, or say why and wait for a
 * click. Returns whether it continues.
 */
function resumeAfterRestart(turn: Turn, store: SessionStore, replies: Replies): boolean {
  // A normal stop is still recorded: the turn that continues has to tell the agent it was not the cause.
  store.setStatus(
    turn.id,
    'interrupted',
    turn.paused ? PAUSED : tr`The service restarted and the task was interrupted`,
  );
  // Something was approved just before the stop: the turn that redoes it is already queued and takes over.
  if (store.latest(turn.replyId)?.status !== 'pending') {
    // A task's notice to the front has no side effects, so it starts over however often it is interrupted; otherwise
    // the result would not reach anyone (D-69).
    const said = store.includes(turn.replyId, [ASKED, ENDED]) ? undefined : blocked(turn);
    if (said) {
      replies.update(turn.replyId, (v) => end(v, { how: 'failed', said }, 0));
      return false;
    }
    // A turn that redoes work after an approval has no command of its own; what it has to do is the original request.
    const from = turn.messageId.startsWith(REDO) ? store.turn(turn.replyId) : turn;
    store.follow(turn, `${RESTART}${turn.id}`, (from ?? turn).prompt);
  }
  replies.update(turn.replyId, (v) => {
    if (!v.facts.includes(RESUMED)) v.facts.push(RESUMED);
    Object.assign(v, { phase: 'working', now: tr`Continuing` });
  });
  return true;
}

export interface RecoverOptions {
  store: SessionStore;
  replies: Replies;
  locks: TopicLocks;
  /** Cleans up this turn's leftover processes and temporary session. */
  clean: (turn: Turn) => Promise<unknown>;
  remind: (replyId: number) => void;
}

/**
 * Those that were running at the last exit are cleaned up and continued one by one. Threads locked by another live
 * process are left alone.
 */
export async function recoverRunning({ store, replies, locks, clean, remind }: RecoverOptions) {
  for (const turn of store.withStatus('running')) {
    if (!locks.acquire(turn.sessionKey).ok) continue;
    try {
      await clean(turn);
      // One that does not continue needs a click; notify the requester.
      if (!resumeAfterRestart(turn, store, replies)) remind(turn.replyId);
    } finally {
      locks.release(turn.sessionKey);
    }
  }
}

/** For the turn that continues, explains the situation before the command, so the agent first checks how far it got. */
export function restartNote(turn: Turn, command: string, store: SessionStore): string {
  if (!isRestart(turn)) return command;
  const why = store.turn(numberOf(turn, RESTART) ?? 0)?.paused
    ? 'The service restarted (an update, a settings change or a shutdown, unrelated to this task)'
    : 'The service restarted';
  return [
    `(Team Harness) ${why}, and the last round was interrupted halfway. Commands that were running have stopped.`,
    'First check how far it got, including file changes, commits, pushes and pull requests, so that nothing is done twice. Then finish the task and answer in full.',
    'Write access approved for the last round has expired. If a write is refused, it is requested again automatically.',
    `The interrupted command:\n${command}`,
  ].join('\n');
}

/**
 * The working directory was recycled, or the service was restored from a backup; this turn tells the agent: it still
 * remembers the conversation and would assume the files are there.
 */
export const RECYCLED =
  '(Team Harness) The working directory of this thread was prepared again: the repositories have the latest code, while software installed earlier, files outside the repositories and changes that were not pushed are gone.';
