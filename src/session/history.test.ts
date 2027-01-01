// The queries behind the pages of the admin console: what they leave out must not change what is shown.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import type { ThreadRef } from '../contracts/index.ts';
import { countTurns, type PastTurnQuery, pastSessions, pastTurns, pastUse } from './history.ts';
import { SessionStore } from './store.ts';

const db = new DatabaseSync(':memory:');
const store = new SessionStore(db);
const DAY = 24 * 3600_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
function turn(thread: ThreadRef, id: string, name: string, prompt: string, days: number, status: 'done' | 'failed') {
  const key = JSON.stringify([thread.space, thread.bot, thread.thread]);
  const n = store.enqueue(key, `om_${prompt}_${days}`, thread, { channel: 'feishu', id, name }, prompt) as number;
  store.setStatus(n, status);
  db.prepare('UPDATE turns SET created_at = ? WHERE id = ?').run(ago(days), n);
}
const room = (space: string, thread: string, more: Partial<ThreadRef> = {}): ThreadRef => ({ space, thread, ...more });
turn(room('oc_1', 'a'), 'on_1', '旧名字', 'Ärger with the API', 40, 'failed');
turn(room('oc_1', 'b', { bot: 'cli_2' }), 'on_1', '旧名字', '查日志', 20, 'done');
turn(room('oc_1', 'a'), 'on_2', '李雷', '100%_完成', 10, 'done');
turn(room('on_dm', '', { private: true }), 'on_1', '林晓', '在吗', 2, 'done');

const all = pastTurns(db, { limit: -1 });
const ids = (q: PastTurnQuery) => pastTurns(db, { limit: -1, ...q }).map((t) => t.id);

it('each condition finds the turns it describes, also for letters outside English and for what means something in SQL', () => {
  const key = all[0]?.sessionKey as string;
  const cases: [PastTurnQuery, (t: (typeof all)[number]) => boolean][] = [
    [{ id: 2 }, (t) => t.id === 2],
    [{ ids: [1, 3, 99] }, (t) => t.id === 1 || t.id === 3],
    [{ sessionKey: key }, (t) => t.sessionKey === key],
    [{ sessionKeys: [key] }, (t) => t.sessionKey === key],
    [{ status: ['failed'] }, (t) => t.status === 'failed'],
    [{ group: 'feishu:oc_1' }, (t) => t.group === 'feishu:oc_1'],
    [{ group: 'feishu:dm:on_dm' }, (t) => t.group === 'feishu:dm:on_dm'],
    [{ person: 'feishu:on_1' }, (t) => t.commander.id === 'on_1'],
    [{ bot: '' }, (t) => t.bot === undefined],
    [{ bot: 'cli_2' }, (t) => t.bot === 'cli_2'],
    [{ since: Date.now() - 15 * DAY }, (t) => t.id > 2],
    [{ text: 'ärger WITH' }, (t) => t.id === 1],
    [{ text: '%_' }, (t) => t.id === 3],
    [{ person: 'feishu:on_1', bot: '', status: ['done'] }, (t) => t.id === 4],
  ];
  for (const [q, is] of cases) {
    const want = all.filter(is).map((t) => t.id);
    assert.ok(want.length > 0);
    assert.deepEqual([ids(q), countTurns(db, q)], [want, want.length], JSON.stringify(q));
  }
  assert.deepEqual(ids({ first: true }), [4, 2, 1]);
  assert.deepEqual(ids({ limit: 2 }), [4, 3]);
});

it('sessions come with the latest match first', () => {
  const key = (id: number) => all.find((t) => t.id === id)?.sessionKey;
  assert.deepEqual(pastSessions(db, {}), [key(4), key(3), key(2)]);
  assert.deepEqual(pastSessions(db, { status: ['failed'] }), [key(1)]);
});

it('use is added up per person, group and bot, with everyone who ever asked and the latest name', () => {
  const use = pastUse(db, Date.now() - 30 * DAY);
  assert.deepEqual(
    use.map((u) => [u.person, u.name, u.group, u.bot, u.count]),
    [
      ['feishu:on_1', '林晓', 'feishu:dm:on_dm', undefined, 1],
      ['feishu:on_2', '李雷', 'feishu:oc_1', undefined, 1],
      ['feishu:on_1', '旧名字', 'feishu:oc_1', 'cli_2', 1],
      ['feishu:on_1', '旧名字', 'feishu:oc_1', undefined, 0],
    ],
  );
  assert.equal(use[0]?.last, all[0]?.createdAt);
});
