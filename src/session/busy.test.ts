// Whether the virtual machine may be restarted now (D-122).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { busy } from './busy.ts';
import type { TurnStatus } from './records.ts';
import { SessionStore } from './store.ts';
import { WaitStore } from './wait-store.ts';

it('a restart waits for tasks and background commands, but not for web services and tasks set aside until later', () => {
  const db = new DatabaseSync(':memory:');
  const [sessions, waits] = [new SessionStore(db), new WaitStore(db)];
  db.exec(`INSERT INTO topics (thread_key, session_key) VALUES ('t', 't');
    INSERT INTO turns (id, thread_key, message_id, thread_json, commander_json, prompt, status) VALUES (1, 't', 'm', '{}', '{}', '', 'done')`);
  const as = (status: TurnStatus) => {
    db.prepare('UPDATE turns SET status = ?').run(status);
    return busy(db);
  };
  const all = ['pending', 'running', 'held', 'done', 'failed', 'interrupted', 'stopped', 'rejected', 'joined'] as const;
  assert.deepEqual(all.filter(as), ['pending', 'running']);
  as('pending');
  sessions.delay(1, Date.now() + 3600_000);
  assert.equal(busy(db), false);
  const add = (kind: 'serve' | 'run') =>
    waits.add({
      ...{ turnId: 1, threadKey: 't', movedAt: 0, follow: false, until: 0, next: '', kind },
      job: { key: kind, name: kind, command: 'x', dir: '/' },
    }).id;
  add('serve');
  assert.equal(busy(db), false);
  const id = add('run');
  assert.equal(busy(db), true);
  waits.end(id, 'cancelled', '');
  assert.equal(busy(db), false);
});
