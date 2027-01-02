// Who may use a computer, and when its owner has to confirm (D-85, D-134, INV-18).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';
import type { ComputerUseFrom, Identity } from '../contracts/index.ts';
import { certify } from './certificate.ts';
import { Permission } from './permission.ts';
import { ComputerStore } from './store.ts';

const zhang: Identity = { channel: 'feishu', id: 'zhang', name: '张三' };
const li: Identity = { channel: 'feishu', id: 'li', name: '李四' };
const EVERY: ComputerUseFrom[] = ['private', 'unheard', 'shared', 'agreed'];

describe('permission to use a computer', () => {
  let store: ComputerStore;
  let p: Permission;
  let id = '';
  let online = true;
  beforeEach(() => {
    store = new ComputerStore(new DatabaseSync(':memory:'));
    online = true;
    p = new Permission(store, () => online);
    id = store.add(zhang, { name: 'mac', system: 'macOS', cert: certify('mac').cert }).id;
  });
  const check = (sessionKey: string, from: ComputerUseFrom, who = zhang) =>
    p.check({ sessionKey, title: '整理桌面', from }, id, who);
  const buttons = (r: ReturnType<typeof check>) => (r.ok ? [] : r.notice?.card.buttons?.map((b) => b.value));
  const always = () => {
    check('first', 'private');
    assert.ok(p.press('first', 'always', zhang).ok);
  };

  it('INV-18: nobody but the owner can use or confirm it, wherever they ask and whatever was allowed', () => {
    always();
    for (const from of EVERY) {
      const r = check('t', from, li);
      assert.ok(!r.ok && !r.notice && /仅限 张三/.test(r.reason), from);
    }
    check('t', 'shared');
    for (const button of ['yes', 'no', 'always']) assert.equal(p.press('t', button, li).ok, false);
    assert.equal(p.confirmed('t', id, li), false);
    assert.ok(p.press('t', 'yes', zhang).ok);
    assert.equal(check('t', 'shared', li).ok, false);
    assert.equal(p.confirmed('t', id, li), false);
  });

  it('asks for every task, except a scheduled run that was agreed to; only a card in the private chat offers the lasting permission', () => {
    assert.deepEqual(check('a', 'agreed'), { ok: true });
    assert.deepEqual(buttons(check('b', 'private')), ['yes', 'always', 'no']);
    for (const from of ['shared', 'unheard'] as const) {
      assert.deepEqual(buttons(check(from, from)), ['yes', 'no']);
      assert.equal(p.press(from, 'always', zhang).ok, false, 'a made-up click does not work either');
    }
    assert.ok(p.press('shared', 'yes', zhang).ok);
    assert.deepEqual(check('shared', 'shared'), { ok: true });
    assert.ok(p.confirmed('shared', id, zhang));
    assert.equal(check('other', 'shared').ok, false, 'the next task asks again');
  });

  it('a card in a group says that everyone there sees what it reads', () => {
    const lines = (from: ComputerUseFrom) => {
      const r = check(from, from);
      return r.ok ? '' : r.notice?.card.lines.join('\n');
    };
    assert.match(lines('shared') ?? '', /群里所有人都能看到/);
    assert.doesNotMatch(lines('private') ?? '', /群里所有人都能看到/);
  });

  it('the lasting permission covers what the owner asks for in the private chat and nothing else', () => {
    always();
    assert.deepEqual(check('next', 'private'), { ok: true });
    for (const from of ['shared', 'unheard'] as const) assert.equal(check(from, from).ok, false, from);
    assert.equal(store.byId(id)?.alwaysAt ? 'set' : 'none', 'set');
  });

  it('withdrawing it stops what relied on it, not what was confirmed by itself; a stopped one cannot start again until it is confirmed', () => {
    always();
    check('relies', 'private');
    check('own', 'shared');
    p.press('own', 'yes', zhang);
    check('own', 'shared');
    assert.deepEqual(p.withdraw({ id }), ['relies']);
    assert.match(p.refusal('relies') ?? '', /收回/);
    assert.equal(p.refusal('own'), undefined);
    assert.deepEqual(check('own', 'shared'), { ok: true });
    assert.equal(check('relies', 'private').ok, false);
    assert.match(p.refusal('relies') ?? '', /收回/);
    p.press('relies', 'yes', zhang);
    assert.deepEqual(check('relies', 'private'), { ok: true });
    assert.equal(p.refusal('relies'), undefined);
  });

  it('a disconnected computer is away, an unpaired one is gone', () => {
    online = false;
    const r = check('t', 'agreed');
    assert.ok(!r.ok && r.away);
    store.remove(id, 'feishu:zhang');
    const gone = check('t', 'agreed');
    assert.ok(!gone.ok && !gone.away);
  });
});
