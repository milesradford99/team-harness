// What a direct-mode turn says when the network line fails under it (D-77). The agents do not know about the line: they
// retry silently for minutes, and in the end some report a login that no longer works.
import { setTimeout as delay } from 'node:timers/promises';
import type { TurnEvent } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

const LOOK_MS = 5_000;

/** trouble: why the line failed the latest model request of this turn; undefined if it works. */
export async function* sayingWhy(
  events: AsyncIterable<TurnEvent>,
  trouble: () => Error | undefined,
  everyMs = LOOK_MS,
): AsyncGenerator<TurnEvent> {
  const from = events[Symbol.asyncIterator]();
  let last: Extract<TurnEvent, { type: 'progress' }> = { type: 'progress', now: tr`Working on it`, steps: [] };
  let said: string | undefined;
  try {
    for (;;) {
      const next = from.next();
      let r: IteratorResult<TurnEvent> | undefined;
      while (!r) {
        const timer = new AbortController();
        const later = delay(everyMs, undefined, { ref: false, signal: timer.signal }).catch(() => undefined);
        r = await Promise.race([next, later]).finally(() => timer.abort());
        const why = trouble()?.message;
        if (r || why === said) continue;
        said = why;
        yield why ? { ...last, now: tr`${why}; retrying` } : last;
      }
      if (r.done) return;
      const e = r.value;
      if (e.type === 'progress') [last, said] = [e, undefined];
      yield e.type === 'ended' ? blamed(e, trouble()) : e;
    }
  } finally {
    await from.return?.();
  }
}

/** The quota being used up is the one failure that is certainly not the line's: the model service said so. */
function blamed(e: Extract<TurnEvent, { type: 'ended' }>, why: Error | undefined): TurnEvent {
  if (!why || e.outcome !== 'error' || e.spent) return e;
  return { ...e, said: why.message.slice(0, 300), error: `${why.message} (${e.error})` };
}
