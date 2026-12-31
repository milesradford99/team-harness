// D-70: how long a turn waits before it tries again by itself. Waiting for the line, the queue and the cards are in the
// contract test retry.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { waitFor } from './retries.ts';

it('waits longer and longer for the model service; for the line only before the last attempt, since it waits for recovery anyway; both stop at the limit', () => {
  const after = [1, 3, 10, 30];
  const all = (kind: 'service' | 'line') => [0, 1, 2, 3, 4].map((tries) => waitFor(after, tries, kind));
  assert.deepEqual(all('service'), [1, 3, 10, 30, undefined]);
  assert.deepEqual(all('line'), [1, 1, 1, 30, undefined]);
});
