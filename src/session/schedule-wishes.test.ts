// D-107: requests from the admin console wait in a table of their own until the service carries them out.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { ScheduleStore } from './schedule-store.ts';

it("after upgrading an old table, unfinished requests are still there; another kind of request does not replace a move waiting for the person's consent, but deleting does", () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE schedule_wishes (schedule_id INTEGER PRIMARY KEY, what TEXT NOT NULL, by TEXT NOT NULL,
    at INTEGER NOT NULL, trouble TEXT, asked INTEGER NOT NULL DEFAULT 0);
    INSERT INTO schedule_wishes VALUES (1, 'move', '管理员', 5, '等待 pm-bob 同意', 1)`);
  const store = new ScheduleStore(db);
  const kinds = () => store.wishes().map((w) => [w.what, w.asked]);
  assert.deepEqual(kinds(), [['move', true]]);
  store.wish(1, 'run', '管理员');
  store.wish(1, 'run', '管理员');
  assert.deepEqual(kinds(), [
    ['move', true],
    ['run', false],
  ]);
  store.wish(1, 'back', '管理员');
  assert.deepEqual(
    kinds().map(([k]) => k),
    ['run', 'back'],
  );
  store.wish(1, 'delete', '管理员');
  assert.deepEqual(
    new ScheduleStore(db).wishes().map((w) => w.what),
    ['delete'],
  );
});
