// How long the conversation was at the agent's last model request, and when that was: continuing it after the prompt
// cache has expired loads all of it again, and the session layer asks first (D-130). It is in context.json in the root
// of the session directory, where the sandbox can neither read nor change it. Written at every request, not at the end
// of a turn: a turn that was stopped or killed halfway also kept the cache warm.
// The totals in sdk-usage.jsonl cannot be used for this: they add up all requests of a turn.
import { readFileSync, writeFileSync } from 'node:fs';
import type { LastContext } from '../contracts/index.ts';
import type { SessionPaths } from './session-dir.ts';

/** What one request sent, by how it was billed. */
export interface Sent {
  input: number;
  cacheRead: number;
  cacheCreation: number;
}

/** Only for requests of the main agent; undefined is ignored. */
export function noteContext(p: Pick<SessionPaths, 'context'>, sent: Sent | undefined) {
  const tokens = sent ? sent.input + sent.cacheRead + sent.cacheCreation : 0;
  // The message that only reports an error has no usage and never reached the model.
  if (tokens) writeFileSync(p.context, JSON.stringify({ tokens, at: Date.now() } satisfies LastContext));
}

/** Missing before the first request, and for sessions from before this was recorded. */
export function lastContext(p: Pick<SessionPaths, 'context'>): LastContext | undefined {
  try {
    const { tokens, at } = JSON.parse(readFileSync(p.context, 'utf8'));
    return typeof tokens === 'number' && typeof at === 'number' ? { tokens, at } : undefined;
  } catch {
    return undefined;
  }
}
