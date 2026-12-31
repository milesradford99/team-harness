// When the front gets a new session (D-69, D-84).
import { createHash } from 'node:crypto';
import { tr } from '../lang/index.ts';
import type { TopicLocks } from './lock.ts';
import type { SessionStore, Topic, Turn } from './store.ts';

const DAY_MS = 24 * 3600_000;

export interface RenewOptions {
  store: SessionStore;
  locks: TopicLocks;
  /** What this chat can read now. */
  readable: (turn: Turn) => unknown;
  /**
   * The old session is no longer needed: keep a copy of the conversation, then delete its directory and note state. Its
   * lock is still held at this point.
   */
  keep: ((old: Topic, bot: string | undefined) => void) | undefined;
  discard: (old: Topic, turn: Turn) => void;
  log: (msg: string, level?: 'warn' | 'info') => void;
  /** The running version. */
  version?: string | undefined;
}

/**
 * Before a turn starts: if the session is a day old, or the version of the service, the role description or the
 * readable repositories changed, a new one replaces it (D-69, D-84). The old directory is then deleted.
 * Returns this turn; its session id may have changed. A session someone has taken over is left alone.
 */
export function renewed(o: RenewOptions, turn: Turn, role: string): Turn {
  const { store, readable, locks, keep, discard, version, log } = o;
  const topic = store.topic(turn.threadKey);
  // The system prompt is fixed when a session starts, so an old session would not see a new one. The version covers
  // all prompts, so nobody has to remember what was changed;
  // the role description is compared as well because there is no version when running from source.
  const guide = createHash('sha256').update(role).digest('hex').slice(0, 12);
  const basis = JSON.stringify([version, guide, readable(turn)]);
  if (!topic || (topic.basis === basis && Date.now() - topic.since < DAY_MS)) return turn;
  if (!locks.acquire(turn.sessionKey).ok) return turn;
  store.renew(turn.threadKey, basis);
  try {
    keep?.(topic, turn.thread.bot);
  } catch (e) {
    log(tr`Cannot keep the conversation of session ${topic.sessionKey}: ${(e as Error).message}`);
  }
  discard(topic, turn);
  locks.release(turn.sessionKey);
  return store.turn(turn.id) ?? turn;
}
