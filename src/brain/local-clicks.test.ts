// How the service picks up clicks made in the admin console (D-112). Whether a click really takes effect is in
// test/contracts/console-approve.test.ts.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { followLocalClicks, LocalClicks } from './local-clicks.ts';

it('INV-05: clicks are handled in order, only the last one on a card counts, and each carries who clicked; one failure does not affect the others or retry forever', () => {
  const db = new DatabaseSync(':memory:');
  const clicks = new LocalClicks(db);
  clicks.put('A', 'reject', 'cli:lin');
  const bad = clicks.put('B', 'once', 'cli:lin');
  const good = clicks.put('A', 'once', 'cli:lee');
  const seen: string[] = [];
  const logs: string[] = [];
  const press = ({ card, button, by }: { card: string; button: string; by: { name: string } }) => {
    seen.push(`${card} ${button} ${by.name}`);
    if (card === 'B') throw new Error('broken');
    return { ok: true, text: '已批准' };
  };
  for (let i = 0; i < 2; i++) followLocalClicks(db, press, (m) => logs.push(m))();
  assert.deepEqual(seen, ['B once lin（本机）', 'A once lee（本机）']);
  assert.deepEqual(clicks.get(good)?.done, { ok: true, text: '已批准' });
  assert.deepEqual(clicks.get(bad)?.done, { ok: false, text: '服务处理时出错，请重试' });
  assert.equal(logs.length, 1);
});
