// Permissions of local projects (D-87): INV-03 (writes follow the person), INV-04 (reads follow the group), INV-12 (the
// only way to change permanent permissions without an admin touches only the new project).
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, it } from 'node:test';
import type { Identity, ResourceRef } from '../contracts/index.ts';
import { createAccess, Grants } from './index.ts';
import { Relations } from './relations.ts';

const who = (id: string): Identity => ({ channel: 't', id, name: id });
const [alice, bob, carol] = ['alice', 'bob', 'carol'].map(who) as [Identity, Identity, Identity];
const tool: ResourceRef = { system: 'local', name: 'recon' };

let db: DatabaseSync;
let grants: Grants;
let desk: ReturnType<typeof createAccess>;
let turnId = 0;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  desk = createAccess({ db, now: Date.now, onTicket: () => {} });
  grants = new Grants(db, 'cli:root');
  grants.setAdmin('t:carol', true);
  grants.register('git', ['shop/order', 'ops/*'], ['hr/salary']);
  for (const g of ['t:main', 't:other', 't:pay']) grants.open(g);
  grants.grant('t:pay', 'read', 'git/hr/salary');
});

const can = (by: Identity, access: 'read' | 'write', ref = tool, group = 't:main') => {
  const id = ++turnId;
  const at = { turnId: id, sessionKey: `s${id}`, commander: by };
  desk.beginTurn({ ...at, group, redo: false });
  const need = { kind: 'resource' as const, ref, access };
  const { decision } = desk.authorize({ ...at, readOnly: false, need, request: 'x' });
  desk.endTurn(id);
  return decision === 'allow';
};
const edges = () =>
  new Relations(db)
    .find({})
    .filter((e) => !/^turn:/.test(`${e.object}`))
    .map((e) => `${e.subject} ${e.relation} ${e.object}`)
    .sort();

describe('registering a new local project (INV-03, INV-04, INV-12)', () => {
  it('every enabled group can read a business project; the requester and admins can write it, others cannot; no other permission changes', () => {
    const before = edges();
    assert.ok(desk.claim('t:main', alice, tool));
    const added = edges().filter((e) => !before.includes(e));
    assert.deepEqual(added, ['res:local/recon in set:business', 'user:t:alice owner res:local/recon']);
    assert.ok(before.every((e) => edges().includes(e)));
    assert.ok(can(bob, 'read', tool, 't:other'));
    assert.ok(can(alice, 'write') && can(carol, 'write'));
    assert.ok(!can(bob, 'write'));
    assert.ok(!can(alice, 'write', { system: 'git', name: 'shop/order' }));
  });

  it('one created in a group that reads sensitive repositories can be read only by that group, and the requester cannot write it from other groups', () => {
    assert.ok(desk.claim('t:pay', alice, tool));
    assert.ok(grants.isSensitive(tool));
    assert.ok(can(alice, 'write', tool, 't:pay'));
    assert.ok(!can(alice, 'read') && !can(alice, 'write') && !can(carol, 'read'));
  });

  it('names already registered, names of connected repositories and server-side tools cannot be registered, and existing permissions stay as they are', () => {
    assert.ok(desk.claim('t:pay', alice, tool));
    const before = edges();
    for (const ref of [
      tool,
      { system: 'git', name: 'hr/salary' },
      { system: 'local', name: 'salary' },
      { system: 'local', name: 'order' },
      { system: 'tools', name: 'x' },
      { system: 'git', name: 'ops/new' },
    ]) {
      assert.ok(!desk.claim('t:main', bob, ref), ref.name);
    }
    assert.deepEqual(edges(), before);
  });

  it('after deleting a project and creating one with the same name, permissions granted before do not carry over', () => {
    desk.claim('t:main', alice, tool);
    grants.grant('t:bob', 'write', 'local/recon');
    assert.ok(can(bob, 'write'));
    grants.setLevel(tool, undefined);
    assert.ok(!can(alice, 'read') && !can(bob, 'write'));
    assert.ok(desk.claim('t:main', carol, tool));
    assert.ok(!can(alice, 'write') && !can(bob, 'write'));
  });

  it('moving to a code platform: writers and owners move along; a group with its own read access moves only if the new repository is sensitive too', () => {
    desk.claim('t:pay', alice, tool);
    grants.grant('t:bob', 'write', 'local/recon');
    const order = { system: 'git', name: 'shop/order' };
    grants.carry(tool, order);
    assert.ok(can(alice, 'write', order) && can(bob, 'write', order));
    assert.ok(!edges().includes('group:t:pay reader res:git/shop/order'));
    grants.register('git', ['shop/order'], ['hr/salary', 'hr/new']);
    const secret = { system: 'git', name: 'hr/new' };
    grants.carry(tool, secret);
    assert.ok(can(bob, 'write', secret, 't:pay') && !can(bob, 'read', secret));
  });

  it('a Harness repository kept on this machine: everyone can read it and only admins can write it, not even people who can write every business repository; the same without any code platform connected', () => {
    db = new DatabaseSync(':memory:');
    desk = createAccess({ db, now: Date.now, onTicket: () => {} });
    grants = new Grants(db, 'cli:root');
    grants.setAdmin('t:carol', true);
    grants.open('t:main');
    grants.setLevel(tool, 'open');
    grants.grant('t:alice', 'write', '业务');
    assert.ok(can(alice, 'read') && !can(alice, 'write') && can(carol, 'write'));
    assert.ok(!grants.isSensitive(tool));
    assert.match(JSON.stringify(desk.query('/scope', 't:main', undefined)), /其他仓库：recon/);
  });
});
