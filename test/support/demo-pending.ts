// A few things waiting for an admin in the demo, which respond to clicks (D-112). There is no real service: clicks are
// handled here, change only demo data, and no task carries on.
import type { DatabaseSync } from 'node:sqlite';
import { Drafts, followLocalClicks } from '../../src/brain/index.ts';
import type { Secrets } from '../../src/config/index.ts';
import type { CardFeedback, Identity } from '../../src/contracts/index.ts';
import { presetSystem } from '../../src/gateway/index.ts';
import { AccessHistory, createAccess } from '../../src/policy/index.ts';
import { ScheduleStore } from '../../src/session/index.ts';
import { say } from './demo-words.ts';

const REPOS = ['acme/order-service', 'acme/web-shop', 'acme/coupon', 'acme/refund-service'];

export function demoPending(db: DatabaseSync, secrets: Secrets) {
  const drafts = new Drafts(db, secrets);
  const github = presetSystem('github', { resources: REPOS, sensitive: ['acme/payment-core'] });
  drafts.check([{ path: 'access/github.json', content: JSON.stringify(github) }]);
  const desk = createAccess({ db, onTicket: () => {} });
  const tasks = new ScheduleStore(db);
  const schedule = (card: string, button: string): CardFeedback | undefined => {
    const id = Number(/^(?:job|schedule):(\d+)/.exec(card)?.[1]);
    if (!id) return undefined;
    const on = button !== 'reject';
    const why = on ? undefined : say`管理员未批准写入。`;
    tasks.set(id, { state: on ? 'active' : 'paused', asked: undefined, auto: undefined, why, fails: 0 });
    return { ok: true, text: button === 'resume' ? say`已启用` : on ? say`已批准` : say`已拒绝` };
  };
  const press = ({ card, button, by }: { card: string; button: string; by: Identity }) =>
    drafts.press(card, button, by) ?? schedule(card, button) ?? desk.press(card, button, by);
  followLocalClicks(db, press, console.error);
}

/** A request with its parameters written out, and long content. */
export function actionTicket(db: DatabaseSync, turn: number, [id, name]: [string, string]) {
  new AccessHistory(db);
  const sql = "UPDATE orders SET status = 'closed'\nWHERE status = 'pending' AND created_at < '2026-11-01'\nLIMIT 500";
  const params = [
    { name: 'database', value: 'orders' },
    { name: 'sql', value: sql },
  ];
  const ref = { system: 'tools', name: 'orders-db' };
  db.prepare(
    `INSERT INTO tickets (id, kind, session_key, turn_id, commander_key, commander_json, resource, ref_json, request, status, created_at, action_json)
     VALUES ('M4PX7R', 'permission', 's', ?, ?, ?, 'tools/orders-db', ?, 'orders-db execute', 'waiting', ?, ?)`,
  ).run(
    ...[turn, `feishu:${id}`, JSON.stringify({ channel: 'feishu', id, name }), JSON.stringify(ref), Date.now() - 4e5],
    JSON.stringify({ name: 'orders-db execute', params, digest: 'demo' }),
  );
}
