// Permissions for server-side tools (D-79): INV-08 (an approval works once for one set of parameters), INV-04 (admins
// decide who gets a tool), INV-03.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';
import type { ActionCall, Identity, ResourceRef, Ticket, TicketNotice } from '../contracts/index.ts';
import { createAccess, Grants } from './index.ts';

const who = (id: string): Identity => ({ channel: 't', id, name: id });
const [bob, carol] = [who('bob'), who('carol')];
const refund: ResourceRef = { system: 'tools', name: 'orders/refund' };
const call = (id: string, amount: string): ActionCall => ({
  name: 'orders refund',
  params: [
    { name: 'id', value: id },
    { name: 'amount', value: amount },
  ],
  digest: `${id}:${amount}`,
});

let grants: Grants;
let desk: ReturnType<typeof createAccess>;
let opened: { ticket: Ticket; notice: TicketNotice }[];
let turnId = 0;

beforeEach(() => {
  const db = new DatabaseSync(':memory:');
  opened = [];
  desk = createAccess({
    db,
    onTicket: (ticket, notice) => {
      if (!opened.some((o) => o.ticket.id === ticket.id)) opened.push({ ticket, notice });
    },
  });
  grants = new Grants(db, 'cli:root');
  grants.setAdmin('t:carol', true);
  grants.register('git', ['shop/order'], []);
  grants.registerTools([
    { name: 'orders/refund', level: 'all' },
    { name: 'finance', level: 'named' },
    { name: 'salary', level: 'sensitive' },
  ]);
  for (const g of ['t:main', 't:other']) grants.open(g);
});

const start = (o: { by?: Identity; group?: string; redo?: boolean } = {}) => {
  const id = ++turnId;
  desk.beginTurn({ turnId: id, sessionKey: 's1', group: o.group ?? 't:main', commander: o.by ?? bob, redo: !!o.redo });
  return { id, by: o.by ?? bob };
};
type Started = ReturnType<typeof start>;
const ask = (t: Started, ref: ResourceRef, action?: ActionCall, readOnly = false) =>
  desk.authorize({
    ...{ sessionKey: 's1', turnId: t.id, commander: t.by, readOnly, request: 'x' },
    need: { kind: 'resource', ref, access: action ? 'write' : 'read', ...(action ? { action } : {}) },
  });
const allowed = (...a: Parameters<typeof ask>) => ask(...a).decision === 'allow';

describe('approving one operation with its parameters written out (INV-08)', () => {
  it('the card lists every parameter; once approved, only that turn can run it, once, with the same parameters', () => {
    const t = start();
    assert.ok(!allowed(t, refund, call('A1', '100')));
    const { ticket, notice } = opened[0] as (typeof opened)[number];
    assert.equal(notice.card.title, 'bob 申请执行 orders refund');
    assert.deepEqual(notice.card.lines.slice(0, 3), ['操作：orders refund', 'id：A1', 'amount：100']);
    desk.endTurn(t.id);
    assert.ok(desk.press(ticket.id, 'once', carol).ok);

    const again = start({ redo: true });
    assert.ok(!allowed(again, refund, call('A1', '999')), 'not with a different amount');
    assert.ok(!allowed(again, { system: 'tools', name: 'finance' }, call('A1', '100')), 'not on another resource');
    assert.ok(!allowed(again, refund, call('A1', '100'), true), 'not in a read-only session');
    const v = ask(again, refund, call('A1', '100'));
    assert.deepEqual(v, { decision: 'allow', grounds: { by: 't:carol', ticket: ticket.id } });
    assert.ok(!allowed(again, refund, call('A1', '100')), 'gone after one use');
  });

  it('an unused approval is withdrawn when the turn ends; it approves the operation, not write access to the resource', () => {
    const t = start();
    ask(t, refund, call('A1', '100'));
    desk.press((opened[0] as (typeof opened)[number]).ticket.id, 'once', carol);
    const again = start({ redo: true });
    const plain = { sessionKey: 's1', turnId: again.id, commander: bob };
    assert.equal(desk.grounds(plain, refund, 'write'), undefined);
    desk.endTurn(again.id);
    assert.ok(!allowed(again, refund, call('A1', '100')));
  });

  it('the same parameters do not open a second request, different ones do; no more are opened when too many are waiting', () => {
    const t = start();
    for (let i = 0; i < 2; i++) ask(t, refund, call('A1', '1'));
    assert.equal(opened.length, 1);
    for (let i = 2; i <= 8; i++) ask(t, refund, call('A1', String(i)));
    assert.equal(opened.length, 5);
  });

  it('no request when the parameters are too long to fit on a card', () => {
    const v = ask(start(), refund, call('A1', 'x'.repeat(9000)));
    assert.match(v.decision === 'deny' ? v.reason : '', /参数过长/);
    assert.equal(opened.length, 0);
  });

  it('people with permanent write access run it directly; being able to write every business repository does not count (INV-03)', () => {
    grants.grant('t:bob', 'write', '业务');
    assert.ok(!allowed(start(), refund, call('A1', '1')));
    grants.grant('t:bob', 'write', 'tools/orders/refund');
    const t = start();
    assert.ok(allowed(t, refund, call('A1', '1')));
    assert.ok(allowed(t, refund, call('A1', '2')));
  });
});

describe('who gets a tool (INV-04)', () => {
  const [finance, salary] = ['finance', 'salary'].map((name) => ({ system: 'tools', name })) as [
    ResourceRef,
    ResourceRef,
  ];

  it('for all groups: every enabled group and private chats can use it; groups that are not enabled cannot', () => {
    assert.ok(allowed(start(), refund));
    assert.ok(allowed(start({ group: 't:dm:bob' }), refund));
    assert.ok(!allowed(start({ group: 't:new' }), refund));
  });

  it('for chosen groups only: other groups and private chats cannot use it, and groups that have it can still go online. A sensitive one stops the group from going online', () => {
    assert.ok(!allowed(start(), finance));
    grants.grant('t:main', 'read', 'tools/finance');
    assert.ok(allowed(start(), finance));
    assert.ok(!allowed(start({ group: 't:other' }), finance));
    assert.ok(!allowed(start({ group: 't:dm:bob' }), finance));
    assert.equal(desk.sensitive('t:main'), false);
    grants.grant('t:other', 'read', 'tools/salary');
    assert.ok(allowed(start({ group: 't:other' }), salary));
    assert.equal(desk.sensitive('t:other'), true);
  });

  it('/scope lists the tools available, and /why explains them', () => {
    const card = desk.query('/scope', 't:main', undefined);
    assert.ok(typeof card === 'object' && card.lines.includes('工具：orders/refund'));
    assert.equal(typeof desk.query('/why orders/refund', 't:main', undefined), 'object');
  });
});
