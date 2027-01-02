// Cards that arrived although Feishu did not say so (200780): which message it is, and that they go on being updated.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { APP_ID, APP_SECRET, MockFeishu } from '../../test/support/mock-feishu.ts';
import type { Card } from '../contracts/index.ts';
import { createFeishuChannel } from './feishu.ts';
import type { ApiMessage, FeishuApi } from './feishu-api.ts';
import { FeishuPlaces } from './feishu-places.ts';

const NOW = Date.now();
const message = (id: string, type: string, app: string, age = 0) =>
  ({
    ...{ message_id: id, msg_type: type, create_time: String(NOW - age) },
    sender: { id: app, sender_type: 'app' },
  }) as ApiMessage;

it('finds the only new card of this app that is not known, in the thread or the main chat', async () => {
  const asked: string[] = [];
  let items: ApiMessage[] = [];
  let down = false;
  const messages = async (kind: string, id: string, order: string) => {
    asked.push(`${kind} ${id} ${order}`);
    if (down) throw new Error('down');
    return { items, next: undefined };
  };
  const places = () =>
    new FeishuPlaces({ messages, sendTo: async () => 'known' } as unknown as FeishuApi, 'me', () => {});
  const lost = [
    message('m5', 'interactive', 'other'),
    message('m4', 'post', 'me'),
    message('m3', 'interactive', 'me'),
    message('m1', 'interactive', 'me', 3600_000),
  ];
  items = lost;
  assert.equal(await places().lostCard({ space: 'oc', thread: 'omt' }, NOW), 'm3');
  assert.equal(await places().lostCard({ space: 'oc', thread: '' }, NOW), 'm3');
  assert.equal(await places().lostCard({ space: 'oc', thread: 're:om' }, NOW), 'm3');
  assert.deepEqual(asked, ['thread omt desc', 'chat oc desc', 'chat oc desc']);
  // The card of another question, posted meanwhile, is newer.
  items = [message('known', 'interactive', 'me'), ...lost];
  const busy = places();
  await busy.post({ space: 'oc', thread: '' }, 'interactive', '{}');
  assert.equal(await busy.lostCard({ space: 'oc', thread: '' }, NOW), 'm3');
  // Two are lost: neither is guessed.
  assert.equal(await places().lostCard({ space: 'oc', thread: '' }, NOW), undefined);
  items = [];
  assert.equal(await places().lostCard({ space: 'oc', thread: '' }, NOW), undefined);
  down = true;
  assert.equal(await places().lostCard({ space: 'oc', thread: 'omt' }, NOW), undefined);
});

it('a private card whose answer was lost goes on being updated and is not sent twice', async (t) => {
  const mock = await MockFeishu.start();
  t.after(() => mock.close());
  const channel = createFeishuChannel({
    ...{ appId: APP_ID, appSecret: APP_SECRET, domain: mock.url, log() {} },
    tuning: { timeoutMs: 500, backoffMs: 1 },
  });
  t.after(() => channel.stop());
  await channel.start({ message() {}, posted: () => {}, click: () => ({ ok: true, text: '' }) });
  mock.fail('POST /im/v1/messages', 'lostResponse');
  const card = (title: string, tone: Card['tone']): Card => ({
    ...{ id: 'c', title, tone, live: true },
    ...{ lines: [], panels: [], buttons: [] },
  });
  const person = { person: 'feishu:on_pm' };
  const ref = await channel.show(person, card('one', 'working'));
  assert.match(ref, /^card:[^:]+$/);
  assert.equal(await channel.show(person, card('two', 'done'), ref), ref);
  const cards = mock.messages.filter((m) => m.msg_type === 'interactive');
  assert.equal(cards.length, 1);
  assert.match(mock.cardOf(cards[0] ?? assert.fail()), /two/);
});
