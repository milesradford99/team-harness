// How long a task must be stopped to count as cold (D-121): too early, and the front desk opens a new task for work
// that should continue.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { idleFor } from './task-status.ts';

it('nothing when stopped for under an hour or still going; hours within two days, then days', () => {
  const hour = 3600_000;
  const after = (ms: number) => idleFor(1000, 1000 + ms);
  assert.equal(idleFor(undefined), undefined);
  assert.equal(after(hour - 1), undefined);
  assert.equal(after(hour), '1 hour');
  assert.equal(after(48 * hour - 1), '47 hours');
  assert.equal(after(48 * hour), '2 days');
});
