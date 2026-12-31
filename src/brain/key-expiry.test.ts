// How many times an expiring credential is reported. Whether the private message really reaches an admin is in the
// scenario test alarms.test.ts.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it, mock } from 'node:test';
import { expiring } from './key-expiry.ts';

const DAY = 24 * 3600_000;

it('one credential is reported once at 14 days, once at 3 days and once after it expires, and a restart does not repeat it; a new one starts over; each credential is reported separately', () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T00:00:00Z') });
  const db = new DatabaseSync(':memory:');
  // The table in watch.ts.
  db.exec('CREATE TABLE notice_cursors (source TEXT PRIMARY KEY, id INTEGER NOT NULL)');
  const say = (expires = '2026-12-31', name = 'github') => expiring(db, [{ name, expires }]).map((a) => a.title);
  // Checks twice a day and notes the days it spoke.
  const days: number[] = [];
  for (let day = 1; day <= 35; day++) {
    const [first, again] = [say(), say()];
    if (first.length) days.push(day);
    assert.deepEqual(again, [], 'what was said is kept in the database');
    mock.timers.tick(DAY);
  }
  assert.equal(days.length, 3);
  const [soon = 0, urgent = 0, gone = 0] = days;
  assert.deepEqual([urgent - soon, gone - urgent], [11, 4], '14 days, 3 days, and past the date');
  assert.match(say('2027-01-10')[0] ?? '', /将于 2027-01-10 到期/, 'replaced with a new one');
  assert.equal(say('2027-01-10', 'gitlab').length, 1);
  mock.timers.reset();
});
