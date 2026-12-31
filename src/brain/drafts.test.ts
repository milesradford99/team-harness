// Draft access configurations (D-57, D-112): when a card cannot show every change, the chat can only reject it; the
// admin console shows everything and can approve (INV-12).
// Pushing a real draft from a repository and clicking the card is in the scenario access-draft.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, it } from 'node:test';
import { Secrets } from '../config/index.ts';
import { createSystems, presetSystem } from '../gateway/index.ts';
import { Grants } from '../policy/index.ts';
import { Drafts } from './drafts.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-drafts-'));
after(() => rmSync(dataDir, { recursive: true, force: true }));
const local = { channel: 'cli', id: 'ops', name: 'ops（本机）' };
const bob = { channel: 'feishu', id: 'on_bob', name: 'bob' };

/** The repository holds a draft that adds n repositories. */
function scene(n: number) {
  const db = new DatabaseSync(':memory:');
  const secrets = new Secrets(dataDir);
  secrets.set({ name: 'gitlab' }, 'x');
  new Grants(db, 'cli:t').setAdmin('feishu:on_ops', true);
  const resources = Array.from({ length: n }, (_, i) => `acme/some-long-service-name-${i}`);
  const file = {
    path: 'access/gitlab.json',
    content: JSON.stringify(presetSystem('gitlab', { key: 'gitlab', resources })),
  };
  const drafts = new Drafts(db, secrets);
  const [card] = drafts.check([file]).ask;
  assert.ok(card);
  return { drafts, card, last: resources.at(-1) ?? '', connected: () => !!createSystems(db).get('gitlab') };
}
const labels = (c: { buttons: { value: string }[] }) => c.buttons.map((b) => b.value);

it('INV-12: when the changes are too long, the card can only reject and points to the admin console; the console shows every change, and approving there applies it', () => {
  const { drafts, card, last, connected } = scene(400);
  assert.deepEqual(labels(card), ['reject']);
  assert.match(card.lines.join('\n'), /请在管理后台的概览中查看全部改动后处理/);
  const [whole] = drafts.waiting();
  assert.equal(whole?.id, card.id);
  assert.deepEqual(labels(whole ?? card), ['apply', 'reject']);
  assert.ok(JSON.stringify(whole?.panels[0]).includes(last), 'not one change missing');
  assert.match(drafts.press(card.id, 'apply', bob)?.text ?? '', /仅管理员可以确认/);
  assert.equal(connected(), false);
  assert.equal(drafts.press(card.id, 'apply', local)?.ok, true);
  assert.equal(connected(), true);
  assert.deepEqual(drafts.waiting(), []);
});

it('rejected in the admin console: not applied, and not asked again', () => {
  const { drafts, card, connected } = scene(1);
  assert.deepEqual(labels(card), ['apply', 'reject']);
  assert.match(drafts.press(card.id, 'reject', local)?.card?.lines.join() ?? '', /ops（本机） 已拒绝/);
  assert.equal(connected(), false);
  assert.deepEqual(drafts.waiting(), []);
});
