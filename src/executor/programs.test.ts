// Finding the agents' programs must not hold up the service.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer } from 'node:net';
import { it } from 'node:test';
import { reportWithoutNetwork } from './programs.ts';

it('the diagnostic report the Agent SDK reads before every turn does not look up the names of open connections', async () => {
  reportWithoutNetwork();
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
  await once(socket, 'connect');
  try {
    const { libuv } = process.report.getReport() as { libuv: { remoteEndpoint?: { host: string } }[] };
    const hosts = libuv.flatMap((h) => h.remoteEndpoint?.host ?? []);
    assert.ok(hosts.length > 0);
    // With the lookup it would be localhost.
    assert.deepEqual([...new Set(hosts)], ['127.0.0.1']);
  } finally {
    socket.destroy();
    server.close();
  }
});
