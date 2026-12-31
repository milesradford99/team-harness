import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';

const server = createServer(createApp('t'));
let base = '';
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/services`;
});
after(() => server.close());

const call = (path: string, o: RequestInit = {}) =>
  fetch(base + path, { headers: { authorization: 'Bearer t' }, ...o });

test('no token always gets 401', async () => {
  assert.equal((await fetch(`${base}/order-service/logs`)).status, 401);
});

test('filters logs by level', async () => {
  const logs = (await (await call('/payment-service/logs?level=error')).json()) as { level: string }[];
  assert.ok(logs.length > 0 && logs.every((l) => l.level === 'error'));
});

test('changes an existing flag', async () => {
  const put = (name: string) => call(`/payment-service/flags/${name}`, { method: 'PUT', body: '{"enabled":true}' });
  assert.equal((await put('refund-v2')).status, 200);
  assert.deepEqual(await (await call('/payment-service/flags')).json(), { 'refund-v2': true });
  assert.equal((await put('nope')).status, 404);
});

test('creates a release', async () => {
  await call('/order-service/releases', { method: 'POST', body: '{"version":"2026.12.23"}' });
  const list = (await (await call('/order-service/releases')).json()) as { version: string }[];
  assert.equal(list.at(-1)?.version, '2026.12.23');
});
