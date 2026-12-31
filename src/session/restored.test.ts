// After restoring from a backup, nothing unfinished at that moment runs again by itself; finished work and followed
// pull requests stay as they were (D-120).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { ReplyStore } from './reply-store.ts';
import { settleRestored } from './restored.ts';
import { type Schedule, ScheduleStore } from './schedule-store.ts';
import { SessionStore } from './store.ts';
import { TopicNoteStore } from './topic-notes.ts';
import { type WaitKind, WaitStore } from './wait-store.ts';

it('running, queued and timed work all stops; following continues; threads are prepared again', () => {
  const db = new DatabaseSync(':memory:');
  const by = { channel: 't', id: 'pm-bob', name: 'pm-bob' };
  const thread = { space: 'main', thread: 't1' };
  const [turns, replies] = [new SessionStore(db), new ReplyStore(db)];
  const [waits, schedules] = [new WaitStore(db), new ScheduleStore(db)];
  const [done, running, pending] = ['m1', 'm2', 'm3'].map((m) => turns.enqueue('a', m, thread, by, '做一下')) as [
    number,
    number,
    number,
  ];
  turns.setStatus(done, 'done');
  turns.setStatus(running, 'running');
  const wait = (kind: WaitKind, more = {}) =>
    waits.add({
      ...{ turnId: done, threadKey: 'a', kind, follow: kind === 'follow', movedAt: 0, until: 1, next: '接着做' },
      ...more,
    }).id;
  wait('time');
  wait('serve', { job: { key: 'k', name: '预览', command: 'x', dir: '/x' } });
  const change = { ref: { system: 'git', name: 'a/b' }, number: 1, url: 'https://git.test/a/b/pull/1' };
  const follow = wait('follow', { change });
  turns.setAgentSession('a', 'claude-code', 'sdk-1');
  turns.setRepos('a', []);
  new TopicNoteStore(db).open('a', {} as never, [], '问题');
  const spec = { title: '日报', when: { cron: '0 9 * * *', zone: 'UTC' }, rev: 1 };
  const daily = { state: 'active', nextAt: 1, owner: by, home: thread, fails: 0, createdAt: 0, spec };
  const { id } = schedules.add(daily as unknown as Omit<Schedule, 'id'>);
  const run = schedules.begin({ scheduleId: id, plannedAt: 1, state: 'running', main: thread, rev: 1 }) as number;
  schedules.setRun(run, { turnId: running });

  assert.equal(settleRestored(db), 2);

  assert.deepEqual(
    [done, running, pending].map((t) => turns.turn(t)?.status),
    ['done', 'interrupted', 'interrupted'],
  );
  assert.equal(replies.load(running).view.ending.how, 'failed');
  assert.deepEqual(
    waits.waiting().map((w) => w.id),
    [follow],
  );
  const topic = turns.topic('a');
  assert.deepEqual([topic?.recycled, topic?.repos, topic?.agentSessionId], [true, undefined, 'sdk-1']);
  assert.equal(new TopicNoteStore(db).get('a'), undefined);
  assert.equal(
    schedules.current(id),
    undefined,
    'otherwise every later run would be skipped because the last one has not finished',
  );
});
