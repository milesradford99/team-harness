// Contract tests: upgrading the table of waits (D-110, INV-23). Old versions let two threads wait for the same pull
// request; an upgrade must neither lose them nor fail to start.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { SessionStore } from './store.ts';
import { WaitStore } from './wait-store.ts';

const PR = 'https://forge.test/acme/order-service/pull/12';

it('waits registered by an old version get an ID; when two threads wait for the same one, only the earlier has it, and both still get the result', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE turns (id INTEGER PRIMARY KEY);
    INSERT INTO turns VALUES (1), (2);
    CREATE TABLE waits (id INTEGER PRIMARY KEY, turn_id INTEGER NOT NULL REFERENCES turns(id), thread_key TEXT NOT NULL,
      kind TEXT NOT NULL, change_json TEXT, reviews INTEGER NOT NULL DEFAULT 0, until TEXT NOT NULL, next TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting', result TEXT, created_at TEXT NOT NULL, ended_at TEXT)`);
  const change = { ref: { system: 'forge', name: 'acme/order-service' }, number: 12, url: PR };
  const add = db.prepare(
    `INSERT INTO waits (turn_id, thread_key, kind, change_json, until, next, created_at) VALUES (?, ?, 'checks', ?, ?, 'x', ?)`,
  );
  for (const [turn, thread] of [
    [1, 'a'],
    [2, 'b'],
  ] as const)
    add.run(turn, thread, JSON.stringify(change), '2026-12-29T00:00:00.000Z', '2026-12-28T00:00:00.000Z');
  // This runs at every start.
  for (const store of [new WaitStore(db), new WaitStore(db)]) {
    assert.deepEqual(
      store.waiting().map((w) => [w.threadKey, w.follow, w.change?.number]),
      [
        ['a', false, 12],
        ['b', false, 12],
      ],
    );
    assert.equal(store.holding(change)?.threadKey, 'a');
  }
});

it('a thread with a background job running keeps its working directory however long it is quiet; it is removed only after the job stops (D-102)', () => {
  const db = new DatabaseSync(':memory:');
  const [sessions, waits] = [new SessionStore(db), new WaitStore(db)];
  db.exec(`INSERT INTO topics (thread_key, session_key, created_at) VALUES ('a', 'sa', '2026-01-01'), ('b', 'sb', '2026-01-01');
    PRAGMA foreign_keys = OFF`);
  const job = { key: 'k', name: '预览', command: 'make', dir: '/w' };
  const at = { turnId: 1, threadKey: 'a', movedAt: 0, follow: false, until: 0, next: '' };
  const { id } = waits.add({ ...at, kind: 'serve', job });
  const idle = () => sessions.idle(new Date('2026-06-01')).map((t) => t.sessionKey);
  assert.deepEqual(idle(), ['sb']);
  waits.end(id, 'cancelled', '');
  assert.deepEqual(idle(), ['sa', 'sb']);
});
