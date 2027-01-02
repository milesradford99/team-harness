// A turn has finished; its result goes into the table of turns and onto the card: it really stopped, or it continues
// right away, or it will retry in a while.

import { tr } from '../lang/index.ts';
import type { Replies } from './replies.ts';
import { end } from './reply-view.ts';
import type { Retries } from './retries.ts';
import type { SessionStore, Turn } from './store.ts';
import { COMPUTER, WAKE } from './turn-kinds.ts';
import type { Result } from './turn-progress.ts';

export interface EndsWith {
  store: SessionStore;
  replies: Replies;
  retries: Retries;
}

const STATUS = { ok: 'done', failed: 'failed', stopped: 'stopped' } as const;

/**
 * INV-09: another process is already writing this thread's transcript, so the second one is refused; a session cannot
 * be resumed twice at once.
 */
export function taken(store: SessionStore, replies: Replies, { id, replyId }: Turn, holder: unknown) {
  store.setStatus(id, 'rejected', tr`The thread is in use by process ${String(holder)}`);
  replies.update(replyId, {
    phase: 'refused',
    facts: [
      tr`Someone has taken over this thread's session, so the task was not run. Send it again once the session has been handed back.`,
    ],
  });
}

export function finish({ store, replies, retries }: EndsWith, turn: Turn, ending: Result, ms: number) {
  const { error, unread: _, ...how } = ending;
  store.setStatus(turn.id, STATUS[how.how], error);
  const next = store.latest(turn.replyId);
  if (next?.status === 'pending') {
    // Approved or answered while it was running: the next turn is already queued, so the card keeps showing it as
    // working.
    const now = next.messageId.startsWith(WAKE)
      ? tr`The result is in; continuing`
      : next.messageId.startsWith(COMPUTER)
        ? tr`Asking to use the computer`
        : tr`Approved; continuing`;
    return replies.proceed(turn.replyId, now, (v) => end(v, how, ms));
  }
  const then = how.how === 'failed' ? retries.failed(turn, how.said, how.spent) : undefined;
  replies.update(turn.replyId, (v) => {
    end(v, then && 'said' in then ? { how: 'failed', said: then.said } : how, ms);
    // Waiting to retry by itself does not count as stopped: no message, no reminder, and "Stop" is still there.
    if (then && 'now' in then) Object.assign(v, { phase: 'working', ...then });
  });
}
