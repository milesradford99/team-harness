// The long connection comes back soon after it ends, with the waits that the real Feishu asks for.
import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { APP_ID, APP_SECRET, MockFeishu } from '../../test/support/mock-feishu.ts';
import { createFeishuChannel } from './feishu.ts';

/** A bot whose long connection is up; Feishu asks for the waits it really asks for. */
async function connected(t: TestContext, hurryMs?: number[]) {
  const mock = await MockFeishu.start();
  t.after(() => mock.close());
  mock.reconnectSec = [30, 120];
  const said: string[] = [];
  const channel = createFeishuChannel({
    ...{ appId: APP_ID, appSecret: APP_SECRET, domain: mock.url, log: (m) => said.push(m) },
    ...(hurryMs ? { tuning: { hurryMs } } : {}),
  });
  t.after(() => channel.stop());
  await channel.start({ message() {}, posted: () => {}, click: () => ({ ok: true, text: '' }) });
  // The answer to the first ping brings the waits again.
  await delay(300);
  const failed = () => said.filter((m) => m.includes('ws connect failed')).length;
  const drop = async () => {
    mock.dropAll();
    while (channel.online()) await delay(20);
  };
  return { mock, channel, said, failed, drop };
}

it('is back within seconds although the first try fails and Feishu asks to wait for minutes', {
  timeout: 20_000,
}, async (t) => {
  const { mock, channel, said, failed, drop } = await connected(t);
  for (const _ of [1, 2]) {
    const before = failed();
    mock.publicUrl = 'http://127.0.0.1:1';
    const from = Date.now();
    await drop();
    while (failed() === before) await delay(20);
    mock.publicUrl = undefined;
    while (!channel.online()) await delay(50);
    assert.ok(Date.now() - from < 7000, `${Date.now() - from} ms`);
  }
  assert.equal(said.filter((m) => m.includes('长连接已恢复') || m.includes('long connection is back')).length, 2);
});

it('tries by itself only a few times, and then waits as long as Feishu asks', { timeout: 20_000 }, async (t) => {
  const { mock, channel, failed, drop } = await connected(t, [100, 100, 100]);
  mock.publicUrl = 'http://127.0.0.1:1';
  await drop();
  await delay(3000);
  // One more if the wait of the SDK, which is random, was over first.
  assert.ok(failed() >= 2 && failed() <= 4, `${failed()} tries`);
  assert.equal(channel.online(), false);
});
