// When requests to Feishu fail, neither the App Secret nor the token gets into the log of the service.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it } from 'node:test';
import { inspect } from 'node:util';
import { APP_ID, APP_SECRET, MockFeishu } from '../../test/support/mock-feishu.ts';
import { createFeishuChannel } from './feishu.ts';

it('says that a request failed, without the App Secret or the token', { timeout: 10_000 }, async (t) => {
  const SECRET = 'secret-of-the-app';
  const TOKEN = 't-token-of-the-app';
  let broken = '/tenant_access_token/internal';
  const server = createServer((req, res) => {
    const path = req.url ?? '';
    if (path.endsWith(broken)) return void res.writeHead(500).end('{"code":1,"msg":"went wrong"}');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 0, tenant_access_token: TOKEN, expire: 7200, bot: { open_id: 'ou_bot' } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const said: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const)
    t.mock.method(
      console,
      level,
      (...a: unknown[]) => void said.push(a.map((x) => inspect(x, { depth: 9 })).join(' ')),
    );
  for (broken of [broken, '/bot/v3/info', '/callback/ws/endpoint']) {
    const channel = createFeishuChannel({
      appId: 'cli_app',
      appSecret: SECRET,
      domain: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      log: (m) => said.push(m),
      tuning: { timeoutMs: 1000, retries: 1, backoffMs: 1, handshakeTimeoutMs: 300 },
    });
    const start = channel.start({ message() {}, posted: () => {}, click: () => ({ ok: true, text: '' }) });
    await Promise.race([start, new Promise((r) => setTimeout(r, 700))]).catch((e: Error) => said.push(e.message));
    await channel.stop();
  }
  const log = said.join('\n');
  assert.match(log, /bot\/v3\/info.*500|went wrong/);
  assert.doesNotMatch(log, new RegExp(`${SECRET}|${TOKEN}`));
});

it('says nothing about an event the app has subscribed to but that is not used here', {
  timeout: 10_000,
}, async (t) => {
  const said: unknown[][] = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const)
    t.mock.method(console, level, (...a: unknown[]) => void said.push(a));
  const mock = await MockFeishu.start();
  t.after(() => mock.close());
  const warnings: string[] = [];
  const channel = createFeishuChannel({
    appId: APP_ID,
    appSecret: APP_SECRET,
    domain: mock.url,
    log: (m, level) => void (level === 'info' || warnings.push(m)),
  });
  t.after(() => channel.stop());
  await channel.start({ message() {}, posted: () => {}, click: () => ({ ok: true, text: '' }) });
  const id = mock.push({ schema: '2.0', header: { event_type: 'im.message.reaction.created_v1' }, event: {} });
  while (!mock.acks.some((a) => a.eventId === id)) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([said, warnings], [[], []]);
});
