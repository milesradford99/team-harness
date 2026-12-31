// Finds threads without activity for a long time, takes their locks and has the executor move their working directories
// away (D-75).

import { plural, tr } from '../lang/index.ts';
import type { TopicLocks } from './lock.ts';
import { botOfKey, type SessionStore } from './store.ts';

export interface RecycleOptions {
  store: SessionStore;
  locks: TopicLocks;
  log: (msg: string, level?: 'warn' | 'info') => void;
}

/**
 * Moves a session's working directory away and returns whether it did; it is synchronous. bot: which bot it belongs to,
 * missing for the first (D-88).
 */
export type Retire = (sessionKey: string, bot: string | undefined) => boolean;

/** It has code that was not pushed and cannot be recycled. */
export type Unsaved = (sessionKey: string) => Promise<boolean>;

/**
 * First looks at each for unpushed code; those used again in the meantime are not in the second round. retire is
 * synchronous, so nothing can happen between taking and releasing the lock.
 * Threads someone has taken over are locked by them and skipped. Returns how many were recycled.
 */
export async function recycle(
  { store, locks, log }: RecycleOptions,
  before: Date,
  unsaved: Unsaved,
  retire: Retire,
): Promise<number> {
  const kept = new Set<string>();
  for (const { sessionKey } of store.idle(before)) if (await unsaved(sessionKey)) kept.add(sessionKey);
  if (kept.size)
    log(
      tr`${kept.size} long-unused ${plural(kept.size, 'thread has', 'threads have')} changes that were not pushed; their working directories are kept: ${[...kept].join(tr`, `)}`,
      'info',
    );
  let count = 0;
  for (const { threadKey, sessionKey } of store.idle(before)) {
    if (kept.has(sessionKey) || !locks.acquire(sessionKey).ok) continue;
    try {
      if (!retire(sessionKey, botOfKey(threadKey))) continue;
      store.setRecycled(threadKey, new Date());
      count++;
    } catch (e) {
      log(tr`Cannot recycle thread ${sessionKey}: ${(e as Error).message}`);
    } finally {
      locks.release(sessionKey);
    }
  }
  return count;
}
