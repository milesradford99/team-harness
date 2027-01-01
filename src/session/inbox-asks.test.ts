// D-96: what a long history leaves in the list. What is settled is recognized from an index, so the index has to agree
// with the rules in inbox-kinds.ts, and a settled task must not cost anything however many there are.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, it } from 'node:test';
import { InboxAsks } from './inbox-asks.ts';
import { kindOf } from './inbox-kinds.ts';
import { InboxStore } from './inbox-store.ts';
import { ReplyStore } from './reply-store.ts';
import { newView, type ReplyView } from './reply-view.ts';
import { SessionStore } from './store.ts';
import { PEER } from './turn-kinds.ts';

const WHO = { channel: 'feishu', id: 'on_1', name: '林晓' };
const DAY = 24 * 3600_000;
const wait = { id: 'AB12CD', title: '等待审批', lines: [] };
const ok = { how: 'ok' } as const;

let db: DatabaseSync;
let store: SessionStore;
let rows: ReplyStore;
let marks: InboxStore;
let runs: Map<number, number>;
/** The requests whose state was read one by one. */
let looked: number[];

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  [store, rows, marks] = [new SessionStore(db), new ReplyStore(db), new InboxStore(db, true)];
  [runs, looked] = [new Map(), []];
});

const view = (id: number) => {
  looked.push(id);
  return rows.load(id).view;
};
const asks = () => {
  const replies = { view, unsettled: () => rows.unsettled() };
  const isRun = (key: string) => key.startsWith('run');
  return new InboxAsks({ store, marks, replies, schedules: { byTurn: () => runs }, isRun });
};
const listed = () =>
  asks()
    .listed(WHO)
    .map((a) => a.replyId);

/** A request that stopped this many days ago and looks like this now. */
function ask(thread: string, days: number, v: Partial<ReplyView>): number {
  const id = store.enqueue(thread, `om_${thread}_${days}`, { space: 'oc_1', thread }, WHO, '做') as number;
  db.prepare('UPDATE turns SET created_at = ?1, ended_at = ?1 WHERE id = ?2').run(
    new Date(Date.now() - days * DAY).toISOString(),
    id,
  );
  rows.save(id, { view: { ...newView(), phase: 'ended', ending: ok, ...v }, ref: undefined }, true);
  return id;
}

it('whatever state a request is in, the index only leaves out what the list would call done, and all of that unless it is waiting', () => {
  const phases = ['queued', 'working', 'held', 'refused', 'ended'] as const;
  const endings = [ok, { how: 'failed', said: '' }, { how: 'stopped', by: '' }] as unknown as ReplyView['ending'][];
  const more: Partial<ReplyView>[] = [
    ...[{}, { waits: [wait] }, { watching: [{ id: 1, title: 'PR' }] }, { watching: [] }],
    ...[
      { asking: {} as NonNullable<ReplyView['asking']> },
      { paused: '已暂停' },
      { denied: '未批准' },
      { lapsed: '已作废' },
    ],
  ];
  // Only the states matter here, not the turns they belong to.
  db.exec('PRAGMA foreign_keys = OFF');
  let n = 0;
  for (const phase of phases)
    for (const ending of endings)
      for (const seen of [undefined, false, true])
        for (const m of more) {
          const v = { ...newView(), phase, ending, ...m, ...(seen === undefined ? {} : { seen }) };
          rows.save(++n, { view: v, ref: undefined }, true);
          const [done, open] = [kindOf(v, undefined) === 'done', rows.unsettled().get(n)];
          if (open === undefined) assert.ok(done, `must still be listed: ${JSON.stringify(v)}`);
          // One that still waits for something is looked at; whether it is done is decided there.
          else assert.ok(!done || open, `would be looked at forever: ${JSON.stringify(v)}`);
        }
});

it('settled ones leave the list after 7 days without being looked at; unsettled, pinned and recent ones stay', () => {
  for (let i = 0; i < 50; i++) ask(`old${i}`, 8 + i, { seen: true });
  const kept = [
    ask('result', 300, { answer: '没看过' }),
    ask('waits', 200, { seen: true, waits: [wait] }),
    ask('pinned', 100, { seen: true }),
    ask('recent', 6, { seen: true }),
  ];
  marks.pin('feishu:on_1', 'pinned', true);
  assert.deepEqual(listed().toSorted(), kept);
  assert.deepEqual([...new Set(looked)].toSorted(), kept);
});

it('a pull request that was merged long ago is settled for good; a new result in the thread counts again', () => {
  const id = ask('a', 30, { answer: '已提交' });
  const [item] = asks().listed(WHO);
  assert.deepEqual([item?.replyId, item?.stale], [id, true]);
  marks.settle(item as NonNullable<typeof item>);
  assert.deepEqual(listed(), []);
  const next = ask('a', 20, { answer: '又改了一版' });
  assert.deepEqual(listed(), [next]);
});

it('what stopped before the page was enabled is settled, unless it still waits for something', () => {
  ask('a', 30, { answer: '好了' });
  const waiting = ask('b', 30, { waits: [wait] });
  marks.enable(false);
  marks.enable(true);
  db.exec('UPDATE inbox_start SET turn = (SELECT max(id) FROM turns)');
  marks = new InboxStore(db, true);
  assert.deepEqual(listed(), [waiting]);
});

it('of a scheduled task only the latest run needs attention, even when that one is settled and gone; a question stays', () => {
  const run = (days: number, v: Partial<ReplyView>) => {
    const id = ask(`run${days}`, days, v);
    runs.set(id, 7);
    return id;
  };
  const asking = run(40, { asking: {} as NonNullable<ReplyView['asking']> });
  run(30, { answer: '没看过' });
  run(20, { ending: { how: 'failed', said: '' } as ReplyView['ending'] });
  run(10, { seen: true });
  assert.deepEqual(listed(), [asking]);
  const latest = run(9, { answer: '今天的' });
  const quiet = run(8, { quiet: true });
  assert.deepEqual(listed(), [latest, asking]);
  assert.ok(!listed().includes(quiet));
  const now = run(1, { answer: '最新的' });
  assert.deepEqual(
    asks()
      .listed(WHO)
      .map((a) => [a.replyId, a.passed]),
    [
      [now, false],
      [asking, true],
    ],
  );
});

it('opening one only reads its own thread, and only the last request there counts', () => {
  const first = ask('a', 3, { answer: '好了' });
  const last = ask('a', 2, { answer: '又好了' });
  for (let i = 0; i < 20; i++) ask(`b${i}`, 1, {});
  assert.equal(asks().find(WHO, last)?.threadKey, 'a');
  assert.equal(asks().find(WHO, first), undefined);
  assert.equal(asks().find({ ...WHO, id: 'on_2' }, last), undefined);
  assert.deepEqual([...new Set(looked)], [last]);
});

it('a turn that only handled a message from another task does not take the place of the result before it, unless it failed', () => {
  const result = ask('a', 3, { answer: '好了' });
  const mail = ask('a', 2, { answer: '已按对方的改动更新' });
  db.prepare('UPDATE turns SET message_id = ? WHERE id = ?').run(`${PEER}1`, mail);
  assert.deepEqual(listed(), [result]);
  rows.save(
    mail,
    { view: { ...newView(), phase: 'ended', ending: { how: 'failed', said: '' } }, ref: undefined },
    true,
  );
  assert.deepEqual(listed(), [mail]);
});
