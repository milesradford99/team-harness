// Where a turn that needs a computer comes from, which decides whether its owner has to confirm it (D-134).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import type { ComputerUseFrom } from '../contracts/index.ts';
import type { Bots } from './bots.ts';
import { MyComputers } from './my-computers.ts';
import { SessionStore, type Turn } from './store.ts';
import type { TaskStore } from './task-store.ts';

const who = { channel: 'feishu', id: 'zhang', name: '张三' };
const turn = (id: number, messageId: string, more: Partial<Turn> = {}) =>
  ({ id, replyId: id, messageId, threadKey: 'k', sessionKey: 's', prompt: '', commander: who, ...more }) as Turn;

function from(now: Turn, o: { before?: Turn[]; unheard?: boolean; agreed?: boolean; group?: boolean } = {}) {
  let got: ComputerUseFrom | undefined;
  const check = (task: { from: ComputerUseFrom }) => {
    got = task.from;
    return { ok: true };
  };
  const db = new DatabaseSync(':memory:');
  const all = [now, ...(o.before ?? [])];
  const store = Object.assign(new SessionStore(db), { turn: (id: number) => all.find((t) => t.id === id) });
  const computers = new MyComputers({
    ...{ db, store },
    bots: { computers: () => ({ check }), of: () => ({ reaches: false }) } as unknown as Bots,
    tasks: { at: () => ({ computer: 'c', title: 't', unheard: !!o.unheard }) } as unknown as TaskStore,
    channel: {},
    scheduling: { computers: { computer: () => undefined, agreed: () => !!o.agreed } },
    access: () => ({ sensitive: () => false }),
  });
  computers.check({ ...now, thread: { space: 'x', thread: 'y', ...(o.group ? {} : { private: true }) } });
  return got;
}

it('only words the owner sent in their private chat, directly or passed on, count as asked for there', () => {
  assert.equal(from(turn(1, 'om_1')), 'private');
  assert.equal(from(turn(1, 'task:7')), 'private');
  assert.equal(from(turn(1, 'task:7'), { unheard: true }), 'unheard');
  for (const id of ['page:1', 'peer:3', 'asked:3', 'ended:3', 'schedule:3'])
    assert.equal(from(turn(1, id)), 'unheard', id);
  const passed = turn(5, 'forward:2');
  assert.equal(from(passed, { before: [turn(2, 'om_2')] }), 'private');
  assert.equal(
    from(passed, { before: [turn(2, 'page:2')] }),
    'unheard',
    'said on the task page, passed on by the front',
  );
  const again = turn(5, 'retry:4', { replyId: 3 });
  assert.equal(from(again, { before: [turn(3, 'om_3')] }), 'private');
  assert.equal(from(again, { before: [turn(3, 'page:3')] }), 'unheard');
});

it('a group always counts as shared, and a run that was confirmed in advance as agreed', () => {
  assert.equal(from(turn(1, 'om_1'), { group: true }), 'shared');
  assert.equal(from(turn(1, 'schedule:1'), { group: true, agreed: true }), 'agreed');
  assert.equal(from(turn(1, 'schedule:1'), { agreed: true }), 'agreed');
});
