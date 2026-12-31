// Whether they may see the tasks of a chat now (D-96): checked every time, and remembered for a while.
import type { Identity, ThreadRef } from '../contracts/index.ts';
import type { TopicAccess } from './access.ts';

/**
 * How long the answer is remembered: the list refreshes every few seconds and the platform cannot be asked each time.
 * After leaving a group they lose sight of it after at most this long.
 */
const ALLOWED_MS = 60_000;

export type Can = (who: Identity, thread: ThreadRef) => Promise<boolean>;

export function allowedIn(access: TopicAccess): Can {
  const seen = new Map<string, { at: number; ok: Promise<boolean> }>();
  return (who, thread) => {
    const key = [who.channel, who.id, thread.private ? '' : thread.space, thread.bot].join('|');
    const known = seen.get(key);
    if (known && Date.now() - known.at < ALLOWED_MS) return known.ok;
    const ok = access.allowed(thread, who).catch(() => false);
    seen.set(key, { at: Date.now(), ok });
    return ok;
  };
}
