// Continues an earlier session (D-30). If the last turn was interrupted before the transcript was written (for example
// because the service was killed), the noted session ID has no transcript, so a new session carries on.
import type { TurnEvent } from '../contracts/index.ts';
import type { Ended } from './agent.ts';

/** lost: what to tell people in the thread when the session cannot be found. */
export async function* resuming(
  resume: string | undefined,
  lost: string,
  attempt: (resume: string | undefined) => AsyncGenerator<TurnEvent, Ended>,
): AsyncGenerator<TurnEvent, Ended> {
  const ended = yield* attempt(resume);
  // This is Claude Code's error message, which has no error code; the Antigravity driver uses the same sentence.
  if (ended.outcome !== 'error' || !resume || !ended.error?.includes('No conversation found')) return ended;
  yield { type: 'notice', text: lost };
  return yield* attempt(undefined);
}
