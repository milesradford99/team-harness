// Why a turn of Claude Code failed: what to say in the thread, and when to stop waiting for its retries.
import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { tr } from '../lang/index.ts';
import type { Ended } from './agent.ts';
import type { ClaudePlan } from './claude-plan.ts';
import { endedBy } from './plan.ts';
import { plainError } from './progress.ts';

export type Failure = Pick<Ended, 'error' | 'said' | 'spent'>;

/**
 * Whether this result is an error. When the model service fails, subtype is still success and the error is in result;
 * it must not count as an answer.
 */
export function failureOf(m: SDKResultMessage, plan: ClaudePlan): Failure | undefined {
  if (m.subtype !== 'success') {
    const error = tr`The turn did not end normally (${m.subtype}): ${m.errors.join(tr`. `)}`;
    return { error, said: plainError(undefined, error) };
  }
  if (!m.is_error) return undefined;
  const said = plainError(m.api_error_status, m.result);
  return { error: m.result, said, ...endedBy(plan.spent(m.api_error_status)) };
}

/**
 * When the login of direct mode expires, Claude Code first renews it and tries again, so the first two times do not
 * count.
 */
const AUTH_TRIES = 3;

/** The login or key no longer works; stop waiting for Claude Code to retry. */
class LockedOut extends Error {
  readonly said: string;
  constructor(tries: number, said: string) {
    super(tr`The model service returned 401 ${tries} times in a row`);
    this.said = said;
  }
}

/**
 * Failed authentication is retried over and over and only given up after more than three minutes (about 190 seconds
 * when measured). After a few 401s in a row, stop waiting.
 */
export async function* unlessLockedOut(said: string, messages: AsyncIterable<SDKMessage>) {
  for await (const m of messages) {
    const refused = m.type === 'system' && m.subtype === 'api_retry' && m.error_status === 401;
    if (refused && m.attempt >= AUTH_TRIES) {
      throw new LockedOut(m.attempt, said);
    }
    yield m;
  }
}

export const thrown = (e: Error) => ({
  error: e.message,
  said: e instanceof LockedOut ? e.said : plainError(undefined, e.message),
});
