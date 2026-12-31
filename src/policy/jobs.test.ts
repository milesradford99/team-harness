// Write access approved for scheduled tasks (D-103): INV-03 (works only in the task's own runs), INV-08 (an approval
// does not grow), INV-12 (only admins can approve).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';
import type { Identity, JobRef, ResourceRef, Ticket, TicketNotice } from '../contracts/index.ts';
import { PERSON_DAYS } from './cards.ts';
import { createAccess, createDirectDesk, Grants } from './index.ts';

const [alice, carol, dave] = ['alice', 'carol', 'dave'].map((id) => ({ channel: 't', id, name: id })) as [
  Identity,
  Identity,
  Identity,
];
const order: ResourceRef = { system: 'git', name: 'shop/order' };
const docs: ResourceRef = { system: 'git', name: 'shop/docs' };
const salary: ResourceRef = { system: 'git', name: 'hr/salary' };
const daily: JobRef = { id: '1', title: '每日汇总' };
const DAY = 24 * 3600_000;

let grants: Grants;
let desk: ReturnType<typeof createAccess>;
let now: number;
let opened: { ticket: Ticket; notice: TicketNotice }[];
let turnId = 0;

beforeEach(() => {
  const db = new DatabaseSync(':memory:');
  now = Date.now();
  opened = [];
  desk = createAccess({ db, now: () => now, onTicket: (ticket, notice) => void opened.push({ ticket, notice }) });
  grants = new Grants(db, 'cli:root');
  grants.setAdmin('t:carol', true);
  grants.register('git', ['shop/*'], ['hr/salary']);
  grants.open('t:main');
});

/** Starts a turn and returns whether it can write now. */
function run(job: JobRef | undefined, by = alice, sessionKey = 's1') {
  const turn = { turnId: ++turnId, sessionKey, commander: by };
  desk.beginTurn({ ...turn, group: 't:main', redo: false, ...(job ? { job } : {}) });
  const writes = (ref: ResourceRef) =>
    desk.authorize({ ...turn, need: { kind: 'resource', ref, access: 'write' }, request: 'git push' }).decision ===
    'allow';
  return { writes, end: () => desk.endTurn(turn.turnId) };
}
const states = (by = alice, refs = [order]) =>
  desk.jobs.needs({ job: '1', group: 't:main', by, bot: undefined, refs }).map((n) => n.state);

describe('write access approved for a scheduled task', () => {
  it("INV-03: works only in this task's own runs, not in the requester's own turns or other tasks", () => {
    assert.ok(desk.jobs.grant(daily, [order], carol));
    const t = run(daily);
    assert.ok(t.writes(order));
    assert.ok(!t.writes(docs), 'only one repository was approved');
    assert.ok(!run(undefined, alice, 's2').writes(order), "did not become the requester's own permission");
    assert.ok(!run({ id: '2', title: '别的任务' }, alice, 's3').writes(order));
  });

  it('INV-12: only an admin can approve it, or turn a request into one for the task', () => {
    assert.equal(desk.jobs.grant(daily, [order], dave), false);
    assert.ok(!run(daily).writes(order));
    const { ticket, notice } = opened[0] as { ticket: Ticket; notice: TicketNotice };
    const buttons = [...notice.card.buttons, ...notice.card.panels.flatMap((p) => p.buttons ?? [])];
    assert.ok(buttons.some((b) => b.value === 'job'));
    assert.equal(desk.press(notice.card.id, 'job', dave).ok, false);
    assert.ok(!run(daily, alice, 's2').writes(order));
    assert.ok(desk.press(notice.card.id, 'job', carol).ok);
    assert.ok(run(daily, alice, 's3').writes(order), ticket.id);
    assert.ok(!run(undefined, alice, 's4').writes(order));
  });

  it('a request from an ordinary task has no option for approving a scheduled task, and clicking with that value does not work either', () => {
    assert.ok(!run(undefined).writes(order));
    const { notice } = opened[0] as { notice: TicketNotice };
    assert.ok(!JSON.stringify(notice.card).includes('"job"'));
    assert.equal(desk.press(notice.card.id, 'job', carol).ok, false);
  });

  it('INV-08: once withdrawn, even a running turn can no longer write', () => {
    desk.jobs.grant(daily, [order], carol);
    const t = run(daily);
    assert.ok(t.writes(order));
    assert.ok(desk.jobs.revoke('1'));
    assert.ok(!t.writes(order));
    assert.equal(desk.jobs.revoke('1'), false);
  });

  it("where the requested writes stand: approving one the group cannot read is useless, and a requester's own permission about to expire is mentioned early", () => {
    assert.deepEqual(states(alice, [order, salary]), ['ask', 'unreadable']);
    run(undefined).writes(order);
    const { notice } = opened[0] as { notice: TicketNotice };
    assert.ok(desk.press(notice.card.id, 'person', carol).ok);
    const soon = () =>
      desk.jobs.needs({ job: '1', group: 't:main', by: alice, bot: undefined, refs: [order] })[0]?.soon;
    assert.deepEqual([states(), soon()], [['have'], undefined]);
    now += (PERSON_DAYS - 3) * DAY;
    assert.deepEqual([states(), soon()], [['have'], true]);
    now += 4 * DAY;
    assert.deepEqual(states(), ['ask']);
  });

  it('a direct-mode bot can write whatever it can read, without approval', () => {
    const db = new DatabaseSync(':memory:');
    new Grants(db, 'cli:root').register('git', ['shop/*'], ['hr/salary']);
    const direct = createDirectDesk({ db });
    const q = { job: '1', group: 't:main', by: alice, bot: undefined, refs: [order] };
    assert.equal(direct.jobs.needs(q)[0]?.state, 'have');
    assert.ok(direct.jobs.caution(undefined));
  });
});
