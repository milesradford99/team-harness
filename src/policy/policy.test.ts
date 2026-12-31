// Unit tests for the permission model: INV-03 (writes follow the person), INV-04 (reads follow the group), INV-08 (one
// approval works once), INV-12 (only admins give permanent permissions).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';
import type { Card, CardPanel, Identity, ResourceRef, SpaceInfo, Ticket, TicketNotice } from '../contracts/index.ts';
import {
  AccessChanges,
  AccessHistory,
  createAccess,
  createDesk,
  createDirectDesk,
  dropTemporary,
  Grants,
} from './index.ts';
import { Relations } from './relations.ts';

const who = (id: string): Identity => ({ channel: 't', id, name: id });
const [alice, bob, carol, dave] = ['alice', 'bob', 'carol', 'dave'].map(who) as [
  Identity,
  Identity,
  Identity,
  Identity,
];
const order: ResourceRef = { system: 'git', name: 'shop/order' };
const salary: ResourceRef = { system: 'git', name: 'hr/salary' };
const DAY = 24 * 60 * 60 * 1000;

let db: DatabaseSync;
let grants: Grants;
let desk: ReturnType<typeof createAccess>;
let now: number;
let opened: { ticket: Ticket; notice: TicketNotice }[];
let turnId = 0;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  now = Date.now();
  opened = [];
  const onTicket = (ticket: Ticket, notice: TicketNotice) => {
    if (!opened.some((o) => o.ticket.id === ticket.id)) opened.push({ ticket, notice });
  };
  desk = createAccess({ db, now: () => now, onTicket });
  grants = new Grants(db, 'cli:root');
  grants.setAdmin('t:carol', true);
  grants.register('git', ['shop/*', 'tools/ci'], ['hr/salary', 'shop/secret']);
  grants.open('t:main');
});

const start = (by: Identity, o: { group?: string; redo?: boolean; session?: string } = {}) => {
  const id = ++turnId;
  const claimed = desk.beginTurn({
    turnId: id,
    sessionKey: o.session ?? 's1',
    group: o.group ?? 't:main',
    commander: by,
    redo: o.redo ?? false,
  });
  return { id, claimed, by, session: o.session ?? 's1' };
};
type Started = ReturnType<typeof start>;
const ask = (t: Started, ref: ResourceRef, access: 'read' | 'write', readOnly = false) =>
  desk.authorize({
    sessionKey: t.session,
    turnId: t.id,
    commander: t.by,
    readOnly,
    need: { kind: 'resource', ref, access },
    request: 'PUT somewhere',
  });
const ok = (t: Started, ref: ResourceRef, access: 'read' | 'write') => ask(t, ref, access).decision === 'allow';

describe('reads follow the group (INV-04)', () => {
  it('an enabled group reads business resources, but not sensitive or unregistered ones, whoever asks', () => {
    for (const by of [alice, carol]) {
      const t = start(by);
      assert.ok(ok(t, order, 'read'));
      assert.ok(!ok(t, salary, 'read'));
      assert.ok(!ok(t, { system: 'git', name: 'other/x' }, 'read'));
    }
    assert.equal(opened.length, 0, 'missing read access opens no approval request');
  });

  it('a resource registered as sensitive on its own does not open up with its category', () => {
    assert.ok(!ok(start(alice), { system: 'git', name: 'shop/secret' }, 'read'));
    assert.ok(ok(start(alice), { system: 'git', name: 'shop/deep/repo' }, 'read'));
  });

  it('a sensitive repository can be read only in the chosen groups, and those groups cannot read websites off the list', () => {
    grants.open('t:hr');
    grants.grant('t:hr', 'read', 'git/hr/salary');
    const t = start(alice, { group: 't:hr' });
    assert.ok(ok(t, salary, 'read'));
    assert.ok(desk.sensitive('t:hr'));
    assert.ok(!desk.sensitive('t:main'));
    const web = (x: Started) =>
      desk.authorize({
        sessionKey: 's1',
        turnId: x.id,
        commander: x.by,
        need: { kind: 'web', host: 'example.com' },
        request: 'GET',
      }).decision;
    assert.equal(web(t), 'deny');
    assert.equal(web(start(alice)), 'allow');
  });

  it('giving a group one ordinary repository of a category does not make it a sensitive group', () => {
    grants.open('t:x');
    grants.grant('t:x', 'read', 'git/shop/order');
    assert.ok(!desk.sensitive('t:x'));
  });

  it('cannot be used when the group is not enabled, has outsiders, or cannot be looked up', () => {
    const space = { name: '群', external: false, members: [alice, carol] };
    assert.equal(desk.room('t:main', space, alice, undefined).ok, true);
    assert.equal(desk.room('t:main', { ...space, external: true }, alice, undefined).ok, false);
    assert.equal(desk.room('t:main', undefined, alice, undefined).ok, false);
    const r = desk.room('t:new', space, alice, undefined);
    assert.ok(!r.ok && r.notice);
    assert.match(r.notice.title, /群组尚未启用，等待 carol 处理/);
    assert.match(r.notice.card.lines.join(), /alice、carol/, 'an admin sees who is in the group now');
    assert.deepEqual(r.notice.people, ['t:carol']);
    assert.equal(desk.press('open:t:new', 'open', alice).ok, false, 'INV-12: only admins can enable a group');
    assert.equal(desk.room('t:new', space, alice, undefined).ok, false);
    assert.equal(desk.press('open:t:new', 'open', carol).ok, true);
    assert.equal(desk.room('t:new', space, alice, undefined).ok, true);
  });

  it('private chats read only business repositories: neither giving access to a group they are often in nor writing it directly for this private chat counts; writes still follow the person', () => {
    grants.grant('t:main', 'read', 'git/hr/salary');
    new Relations(db).add({ subject: 'group:t:dm:p1', relation: 'reader', object: 'res:git/hr/salary' }, { by: 'x' });
    const t = start(carol, { group: 't:dm:p1' });
    assert.ok(ok(t, order, 'read'));
    assert.ok(!ok(t, salary, 'read'));
    assert.ok(!ok(t, salary, 'write'), 'not even an admin can read or write sensitive repositories in a private chat');
    assert.ok(!ok(t, { system: 'git', name: 'other/x' }, 'read'));
    assert.ok(!desk.sensitive('t:dm:p2'));
    assert.deepEqual(
      desk.readable('t:dm:p1', undefined).map((r) => r.name),
      ['tools/ci'],
    );
    grants.grant('t:alice', 'write', 'git/shop/order');
    assert.ok(ok(start(alice, { group: 't:dm:p1' }), order, 'write'));
    assert.ok(!ok(start(bob, { group: 't:dm:p1' }), order, 'write'));
  });

  it('whether private chat is allowed: checked every time by whether they are still in an enabled group without outsiders; not allowed when that cannot be looked up', async () => {
    grants.open('t:hr');
    let spaces: Record<string, SpaceInfo> = {
      main: { name: '订单群', external: false, members: [alice] },
      hr: { name: '人事群', external: true, members: [alice, bob] },
      closed: { name: '没启用的群', external: false, members: [dave] },
    };
    const can = async (p: Identity) => {
      const r = await desk.privateRoom(
        `t:dm:${p.id}`,
        p,
        async (space) => {
          const s = spaces[space];
          if (!s) throw new Error('cannot be looked up');
          return s;
        },
        undefined,
      );
      return r.ok || r.reason;
    };
    assert.equal(await can(alice), true);
    for (const p of [bob, dave]) assert.match(String(await can(p)), /已启用的群组/);
    spaces = { ...spaces, main: { name: '订单群', external: false, members: [bob] } };
    assert.match(String(await can(alice)), /已启用的群组/, 'stops working right after leaving the group');
    assert.equal(await can(bob), true);
    spaces = {};
    assert.match(String(await can(bob)), /无法确认/);
  });

  it('direct mode: with outsiders, or when the group cannot be looked up, even listed people cannot use it; people off the list never can', () => {
    const direct = createDirectDesk({ db });
    const space = { name: '群', external: false, members: [alice, carol] };
    assert.equal(direct.room('t:main', space, carol, undefined).ok, true);
    assert.equal(direct.room('t:main', space, alice, undefined).ok, false);
    assert.equal(direct.room('t:main', { ...space, external: true }, carol, undefined).ok, false);
    assert.equal(direct.room('t:main', undefined, carol, undefined).ok, false);
  });

  it('INV-04, INV-12: in direct mode, being authorized to use it and being an admin are separate: they can use it but not authorize others; still not with outsiders present; sandbox mode ignores it', () => {
    const direct = createDirectDesk({ db });
    const space = { name: '群', external: false, members: [alice, carol] };
    const asked = direct.room('t:main', space, bob, undefined);
    assert.ok(!asked.ok && asked.notice, 'send admins a private message');
    assert.deepEqual(asked.notice.people, ['t:carol']);
    const { id } = asked.notice.card;
    assert.equal(direct.press(id, 'allow', bob).ok, false, 'cannot authorize themselves');
    assert.equal(direct.room('t:main', space, bob, undefined).ok, false);
    assert.equal(direct.press(id, 'allow', carol).ok, true);
    assert.equal(direct.room('t:main', space, bob, undefined).ok, true);
    assert.equal(direct.room('t:main', { ...space, external: true }, bob, undefined).ok, false);
    assert.equal(direct.press('use:t:alice', 'allow', bob).ok, false, 'an authorized person cannot authorize others');
    assert.deepEqual(grants.admins(), ['t:carol']);
    assert.ok(!ok(start(bob), order, 'write'), 'switching back to sandbox mode adds no permissions');
    grants.setUser('t:bob', false);
    assert.equal(direct.room('t:main', space, bob, undefined).ok, false);
  });

  it('malformed resource names all count as unregistered', () => {
    for (const name of ['shop/../hr/salary', 'shop/a b', 'shop/', 'shop/x.', 'shop/a%2fb', 'shop/\u202Ex']) {
      assert.ok(!desk.registered({ system: 'git', name }), name);
    }
    assert.ok(desk.registered({ system: 'GIT', name: 'Shop/Order' }), 'letter case makes no difference');
  });
});

describe('writes follow the person (INV-03)', () => {
  it("a personal permission works only in that person's own turns; others in the same thread cannot borrow it", () => {
    grants.grant('t:alice', 'write', 'git/shop/order');
    assert.ok(ok(start(alice), order, 'write'));
    assert.ok(!ok(start(bob), order, 'write'));
    assert.ok(!ok(start(alice), { system: 'git', name: 'shop/pay' }, 'write'));
  });

  it('what the group cannot read, neither people with write access nor admins can write in that group', () => {
    grants.grant('t:alice', 'write', 'git/hr/salary');
    assert.ok(!ok(start(alice), salary, 'write'));
    assert.ok(!ok(start(carol), salary, 'write'));
    assert.equal(opened.length, 0, 'no approval request for what the group cannot read');
  });

  it('role groups, nested groups and withdrawals all take effect at once', () => {
    grants.grant('t:bob', 'member', 'role:backend');
    grants.grant('role:backend', 'member', 'role:dev');
    grants.grant('role:dev', 'write', '业务');
    const t = start(bob);
    assert.ok(ok(t, order, 'write'));
    grants.revoke('t:bob', 'member', 'role:backend');
    assert.ok(!ok(t, order, 'write'));
  });

  it('role groups that contain each other neither loop forever nor give extra', () => {
    grants.grant('role:a', 'member', 'role:b');
    grants.grant('role:b', 'member', 'role:a');
    grants.grant('t:bob', 'member', 'role:a');
    assert.ok(!ok(start(bob), order, 'write'));
    grants.grant('role:b', 'write', 'git/shop/order');
    assert.ok(ok(start(bob), order, 'write'));
  });

  it('a permission given to a person expires after 90 days', () => {
    grants.grant('t:alice', 'write', 'git/shop/order');
    now += 89 * DAY;
    assert.ok(ok(start(alice), order, 'write'));
    now += 2 * DAY;
    assert.ok(!ok(start(alice), order, 'write'));
  });

  it('a read-only session can never write and opens no approval request', () => {
    assert.equal(ask(start(carol), order, 'write', true).decision, 'deny');
    assert.equal(ask(start(alice), order, 'write', true).decision, 'deny');
    assert.equal(opened.length, 0);
  });

  it('nothing is left once the turn ends', () => {
    const t = start(carol);
    assert.ok(ok(t, order, 'write'));
    desk.endTurn(t.id);
    assert.ok(!ok(t, order, 'read'));
  });
});

describe('approval requests (INV-08)', () => {
  const need = (by: Identity) => {
    const v = ask(start(by), order, 'write');
    assert.equal(v.decision, 'deny');
    return opened.at(-1)?.ticket.id as string;
  };

  it('missing write access opens one request that says what is missing, who can approve and not to retry; the same thing does not open another', () => {
    const t = start(alice);
    const v = ask(t, order, 'write');
    assert.ok(v.decision === 'deny' && v.ticket);
    assert.match(v.reason, /alice 没有 git\/shop\/order 的写入权限.*等待负责人或管理员审批.*不要重试/);
    const again = ask(t, order, 'write');
    assert.ok(again.decision === 'deny' && again.ticket === v.ticket);
    assert.equal(opened.length, 1);
    const { title, lines, people, card } = (opened[0] as { notice: TicketNotice }).notice;
    assert.deepEqual(people, ['t:carol']);
    assert.equal(title, '等待负责人或管理员审批', 'an unknown name does not show the ID to people');
    for (const said of [lines.join(), card.lines.join()]) {
      assert.match(
        said,
        /仅本次任务可写入该仓库，任务结束后权限自动收回/,
        'what is approved is permission on this repository, and both sides say so (INV-08)',
      );
    }
    assert.doesNotMatch(lines.join(), /git\/shop|PUT|审批单/);
  });

  it('just once: only the turn opened automatically for the requester can write, and it is gone after use', () => {
    const id = need(alice);
    assert.equal(desk.press(id, 'once', alice).ok, false, 'cannot approve their own request');
    assert.equal(desk.press(id, 'once', bob).ok, false);
    assert.equal(desk.press(id, 'once', carol).ok, true);
    assert.equal(desk.press(id, 'once', carol).ok, false, 'decided only once');
    assert.ok(!ok(start(alice), order, 'write'), 'not in a turn that was not opened automatically');
    assert.equal(start(bob, { redo: true }).claimed.length, 0, 'others cannot take it');
    assert.equal(start(alice, { redo: true, session: 's2' }).claimed.length, 0, 'other threads cannot take it');
    const redo = start(alice, { redo: true });
    assert.deepEqual(
      redo.claimed.map((c) => c.id),
      [id],
    );
    assert.ok(ok(redo, order, 'write'));
    assert.ok(!ok(redo, { system: 'git', name: 'shop/pay' }, 'write'), 'only the approved resource');
    assert.ok(!ok(start(bob), order, 'write'), "someone else's turn running at the same time cannot borrow it");
    desk.endTurn(redo.id);
    assert.ok(!ok(redo, order, 'write'));
    const next = start(alice, { redo: true });
    assert.equal(next.claimed.length, 0, 'used only once');
    assert.ok(!ok(next, order, 'write'), 'not in their next turn either');
  });

  it('one job missing two permissions: both approved requests go to the same turn', () => {
    const t = start(alice);
    ask(t, order, 'write');
    ask(t, { system: 'git', name: 'shop/pay' }, 'write');
    for (const o of opened) desk.press(o.ticket.id, 'once', carol);
    assert.equal(start(alice, { redo: true }).claimed.length, 2);
  });

  it('after restoring from a backup, unused approvals do not count', () => {
    const unused = need(alice);
    desk.press(unused, 'once', carol);
    dropTemporary(db);
    assert.equal(start(alice, { redo: true }).claimed.length, 0);
    assert.notEqual(need(alice), unused);
  });

  it('expires after 7 days without an answer; asking again makes a new request', () => {
    const id = need(alice);
    now += 7 * DAY + 1;
    assert.match(desk.press(id, 'once', carol).text, /已过期/);
    assert.notEqual(need(alice), id);
  });

  it('after a rejection this turn opens no more requests, and the next turn tells the agent the result once', () => {
    const t = start(alice);
    ask(t, order, 'write');
    const id = opened[0]?.ticket.id as string;
    assert.ok(desk.press(id, 'reject', carol).ok);
    assert.match((ask(t, order, 'write') as { reason: string }).reason, /已被拒绝/);
    assert.equal(opened.length, 1);
    assert.deepEqual(
      desk.rejections('s1').map((x) => x.id),
      [id],
    );
    assert.equal(desk.rejections('s1').length, 0);
  });

  it('goes to the owners when there are any; owners can approve "just once" but not permanently (INV-12)', () => {
    grants.grant('t:dave', 'own', 'git/shop/order');
    const id = need(alice);
    assert.deepEqual(opened[0]?.notice.people, ['t:dave']);
    assert.equal(desk.press(id, 'person', dave).ok, false);
    assert.ok(!ok(start(alice), order, 'write'));
    assert.equal(desk.press(id, 'once', dave).ok, true);
  });

  it('admins can approve permanently, or for a whole role group, but only a group the requester is in', () => {
    grants.grant('t:alice', 'member', 'role:dev');
    const id = need(alice);
    const long = opened[0]?.notice.card.panels.flatMap((p) => p.buttons ?? []);
    assert.ok(long?.some((b) => b.value === 'role:dev' && b.confirm));
    assert.equal(desk.press(id, 'role:ops', carol).ok, false);
    assert.equal(desk.press(id, 'role:dev', carol).ok, true);
    grants.grant('t:bob', 'member', 'role:dev');
    assert.ok(ok(start(bob), order, 'write'));
    const other = need(dave);
    assert.equal(desk.press(other, 'person', carol).ok, true);
    assert.ok(ok(start(dave), order, 'write'));
  });

  it('without admins, says that nobody can approve and opens no request', () => {
    grants.setAdmin('t:carol', false);
    const v = ask(start(alice), order, 'write');
    assert.match(v.decision === 'deny' ? v.reason : '', /尚未设置管理员/);
    assert.equal(opened.length, 0);
  });
});

describe('looking up and withdrawing permissions', () => {
  it('says who, when and which request; a withdrawal works at once, and only an admin can do it (INV-12)', () => {
    ask(start(alice), order, 'write');
    const id = opened[0]?.ticket.id as string;
    desk.press(id, 'person', carol);
    const card = desk.query('谁能写 order', 't:main', undefined);
    assert.equal(card, undefined, 'resources registered by category need the full name');
    const why = desk.query('/why git/shop/order', 't:main', undefined) as Card;
    assert.match(why.lines.join('\n'), /^alice：写入 order$/m);
    const more = why.panels[0] as CardPanel;
    assert.match(more.lines.join('\n'), new RegExp(`alice：由 carol 于 .*审批单 ${id}.*有效期至`));
    const button = more.buttons?.[0]?.value as string;
    assert.equal(desk.press(why.id, button, alice).ok, false);
    assert.ok(ok(start(alice), order, 'write'));
    const r = desk.press(why.id, button, carol);
    assert.ok(r.ok && r.card?.panels[0]?.buttons?.length === 0);
    assert.ok(!ok(start(alice), order, 'write'));
  });

  it('a repository this group cannot see looks as if it did not exist; ordinary messages are not taken for a lookup', () => {
    assert.match(desk.query('/why salary', 't:main', undefined) as string, /仓库 salary 未接入，或该群组没有读取权限/);
    for (const asked of ['谁能写 ci？', '谁可以改ci', 'who can edit ci?', 'Who can write to ci'])
      assert.equal((desk.query(asked, 't:main', undefined) as Card).title, 'ci 的写入权限', asked);
    assert.equal(desk.query('who can write a poem', 't:main', undefined), undefined);
    assert.equal(desk.query('谁能写一首诗', 't:main', undefined), undefined);
    assert.doesNotMatch(JSON.stringify(desk.query('/scope', 't:main', undefined)), /salary|secret/);
  });
});

describe('commands on the machine', () => {
  it('unregistered resources and wrong names cannot be added', () => {
    assert.throws(() => grants.grant('t:alice', 'write', 'git/shpo/order'), /未接入/);
    assert.throws(() => grants.grant('alice', 'write', 'git/shop/order'), /<渠道>:<编号>/);
    assert.throws(() => grants.grant('role:dev', 'read', 'git/shop/order'), /<渠道>:<编号>/);
  });

  it('withdrawing by number: gone after the first time, and a second time says it no longer exists', () => {
    grants.grant('t:alice', 'write', 'git/shop/order');
    const id = new AccessHistory(db).current().find((e) => e.subject === 'user:t:alice')?.id as number;
    assert.match(grants.drop(id), /^已撤销：t:alice 对 order 的权限$/);
    assert.equal(grants.drop(id), '该权限已不存在');
  });

  it('after a system is registered again, resources that were dropped stop working at once', () => {
    assert.ok(ok(start(carol), order, 'write'));
    grants.register('git', ['tools/ci'], []);
    assert.ok(!ok(start(carol), order, 'write'));
  });

  it('every change is recorded, withdrawals too', () => {
    grants.grant('t:alice', 'write', 'git/shop/order');
    grants.revoke('t:alice', 'write', 'git/shop/order');
    const log = db.prepare(`SELECT change, by FROM relation_log WHERE subject = 'user:t:alice' ORDER BY id`).all();
    assert.deepEqual(
      log.map((l) => ({ ...l })),
      [
        { change: 'add', by: 'cli:root' },
        { change: 'remove', by: 'cli:root' },
      ],
    );
  });
});

it('relation table: agrees with deriving each case by hand (200 random sets)', () => {
  const rel = new Relations(new DatabaseSync(':memory:'), () => 1000);
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const members: [string, string][] = [];
  const writers: [string, string][] = [];
  for (let i = 0; i < 40; i++) {
    const m: [string, string] = [pick(3) ? `role:${pick(8)}` : `user:${pick(6)}`, `role:${pick(8)}`];
    members.push(m);
    rel.add({ subject: m[0], relation: 'member', object: m[1] }, { by: 'x' });
    if (i % 3) continue;
    const expiresAt = pick(3) ? undefined : 999;
    const w: [string, string] = [`role:${pick(8)}`, `res:${pick(4)}`];
    if (rel.find({ subject: w[0], relation: 'writer', object: w[1] }).length) continue;
    rel.add({ subject: w[0], relation: 'writer', object: w[1] }, expiresAt ? { by: 'x', expiresAt } : { by: 'x' });
    if (!expiresAt) writers.push(w);
  }
  const reach = (from: string) => {
    const seen = new Set([from]);
    for (const s of seen) for (const [a, b] of members) if (a === s) seen.add(b);
    return seen;
  };
  for (let i = 0; i < 200; i++) {
    const [u, r] = [`user:${pick(6)}`, `res:${pick(4)}`];
    const expected = writers.some(([a, b]) => b === r && reach(u).has(a));
    assert.equal(rel.has(u, ['writer'], [r]), expected, `${u} ${r}`);
  }
});

it("INV-18: with sandboxed and direct bots in use together, a computer's confirmation card still goes to the computer side, not to direct-mode authorization", () => {
  const mixed = createDesk({
    ...{ db, onTicket: () => {}, direct: (bot: string | undefined) => bot === 'local' },
    adminCards: (card) => (card.startsWith('use:computer:') ? { ok: true, text: '已允许' } : undefined),
  });
  assert.equal(mixed.press('use:computer:s1', 'yes', bob).text, '已允许');
  assert.equal(mixed.press('use:t:bob', 'allow', carol).text, '已授权');
});

it('INV-12: withdrawing from a notice takes back only what that one added, not what was given later; admins who were removed get the notice too', () => {
  const changes = new AccessChanges(db);
  let t = now;
  const rel = new Relations(db, () => ++t);
  const [write, member] = [
    { subject: 'user:t:bob', relation: 'writer', object: 'res:git/shop/order' },
    { subject: 'user:t:bob', relation: 'member', object: 'role:dev' },
  ] as const;
  const from = changes.last();
  rel.add(write, { by: 't:dave' });
  rel.add(member, { by: 't:dave' });
  const [n, more] = changes.notices(from);
  assert.ok(n && !more, 'consecutive changes by the same person share one card');
  assert.equal(n.card.lines.length, 2);
  rel.add(member, { by: 't:carol' });
  assert.equal(changes.press(n.card.id, 'undo', bob)?.ok, false);
  assert.equal(changes.press(n.card.id, 'undo', carol)?.ok, true);
  assert.equal(rel.find(write).length, 0);
  assert.equal(rel.find(member).length, 1, 'an admin gave it again later, so it stays');

  const before = changes.last();
  grants.setAdmin('t:dave', true);
  grants.setAdmin('t:carol', false);
  const [gone] = changes.notices(before);
  assert.deepEqual(gone?.people.sort(), ['t:carol', 't:dave']);
  assert.equal(gone?.card.buttons.length, 0, 'admins can be changed only on the machine');
});

it('D-64, approval records: unanswered ones have no result; approved ones say how and by whom', async () => {
  const history = new AccessHistory(db);
  const t = start(alice);
  void ask(t, order, 'write');
  const id = opened[0]?.ticket.id ?? '';
  assert.deepEqual([history.ticket(id)?.choice, history.ticket(id)?.decidedBy], [undefined, undefined]);
  desk.press(id, 'once', carol);
  assert.deepEqual([history.ticket(id)?.choice, history.ticket(id)?.decidedBy?.id], ['once', 'carol']);
});

describe('handling approvals in the admin console (D-112)', () => {
  const local: Identity = { channel: 'cli', id: 'ops', name: 'ops（本机）' };

  it('INV-12: whoever works on the machine that runs the service can approve, permanently too; they are not on the admin or member lists, and a chat identity cannot pass for them', () => {
    const first = start(alice);
    void ask(first, order, 'write');
    const id = opened[0]?.ticket.id ?? '';
    for (const by of [who('cli:ops'), { ...who('ops'), channel: 'clip' }])
      assert.equal(desk.press(id, 'person', by).ok, false, `${by.channel}:${by.id}`);
    assert.ok(desk.press(id, 'person', local).ok);
    assert.ok(ok(start(alice), order, 'write'));
    assert.deepEqual(grants.admins(), ['t:carol']);
    assert.ok(!ok(start(bob), order, 'write'));
    assert.equal(db.prepare("SELECT count(*) AS n FROM names WHERE key LIKE 'cli:%'").get()?.n, 0);
  });

  it("INV-05, INV-08: permanent access obtained elsewhere while waiting is credited to whoever gave it; without it, nobody's click counts and no one-time permission is left behind", () => {
    void ask(start(alice), order, 'write');
    const id = opened[0]?.ticket.id ?? '';
    const changes = new AccessChanges(db);
    // None of these count: given to someone else, read only, or written directly for that turn.
    grants.grant('t:bob', 'write', 'git/shop/order');
    for (const by of [local, carol, alice]) assert.equal(desk.press(id, 'have', by).ok, false);
    assert.deepEqual(changes.met(), []);
    grants.grant('t:alice', 'member', 'role:dev');
    grants.grant('role:dev', 'write', 'git/shop/order');
    assert.deepEqual(changes.met(), [id]);
    assert.ok(desk.press(id, 'have', local).ok);
    const done = new AccessHistory(db).ticket(id);
    assert.deepEqual([done?.choice, done?.decidedBy?.channel, done?.decidedBy?.id], ['have', 'cli', 'root']);
    grants.revoke('role:dev', 'write', 'git/shop/order');
    assert.ok(!ok(start(alice, { redo: true }), order, 'write'), 'gone once the permanent permission was withdrawn');
  });
});
