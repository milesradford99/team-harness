// D-96: the page asks for its list every few seconds; as long as nothing changed the service only says so.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { FakeDevice } from '../../test/support/task-page.ts';
import type { Card, ChannelAdapter, Inbox } from '../contracts/index.ts';
import type { List } from './protocol.ts';
import { createTaskPage } from './service.ts';

it('a list that has not changed is not sent again; a change is, and so is everything to a page that has nothing yet', async () => {
  let link = '';
  let hidden = 0;
  const channel = {
    show: async (_: unknown, card: Card) => {
      link = card.link?.url ?? '';
    },
    send: async () => '',
  } as unknown as ChannelAdapter;
  const page = createTaskPage({
    ...{ db: new DatabaseSync(':memory:'), host: '10.0.0.1', port: 80, channel, log: () => {} },
    ...{ inbox: () => ({ list: async () => ({ items: [], hidden }) }) as unknown as Inbox, render: (x) => x },
    ...{ box: () => [], inside: () => true },
  });
  await page.invite({ channel: 'feishu', id: 'on_1', name: '林晓' }, { space: 'on_1', thread: '', private: true });
  const device = new FakeDevice(link);
  device.post = async (body) => {
    const bytes = (await page.answer(body)) as Uint8Array<ArrayBuffer> | undefined;
    return { status: bytes ? 200 : 401, bytes: bytes ?? new Uint8Array() };
  };
  assert.ok(await device.enroll());
  const list = async (have?: string) => {
    const r = await device.ask({ do: 'list' }, { have });
    assert.ok(r?.ok);
    return r;
  };
  const first = await list();
  assert.equal((first.value as List).hidden, 0);
  const same = await list(first.tag);
  assert.deepEqual([same.tag, 'value' in same], [first.tag, false]);
  hidden = 1;
  const next = await list(first.tag);
  assert.notEqual(next.tag, first.tag);
  assert.equal((next.value as List).hidden, 1);
  assert.equal(((await list()).value as List).hidden, 1);
});
