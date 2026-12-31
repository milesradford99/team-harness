// Contract: sending requests through the line (D-77): when Node rejects a connection right after it is made, another
// one is used instead of telling people that the connection broke.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { it } from 'node:test';
import { sender } from '../../src/gateway/index.ts';

// Before giving a connection to a request, Node 26 closes it if data has already arrived (so that leftovers of the last
// answer are not taken for this one).
// Our connections are handed over during the TLS handshake, so a quick handshake from the other side can trigger this:
// on a busy machine, requests through the line sometimes reported "socket hang up".
it('data has already arrived on a new connection: the request was not sent, so it uses another one', async () => {
  const peers: Socket[] = [];
  const asked: string[] = [];
  const server = createServer((c) => {
    peers.push(c);
    c.on('error', () => {}).on('data', (d) => {
      asked.push(String(d).split('\r\n')[0] ?? '');
      c.end('HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok');
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const net = sender(async () => {
    const accepted = once(server, 'connection');
    const s = connect((server.address() as AddressInfo).port, '127.0.0.1');
    await Promise.all([once(s, 'connect'), accepted]);
    // Only the first one: written at this moment, before the event loop can read. HTTP skips empty lines, so Node
    // versions without the check succeed as usual.
    if (peers.length === 1) peers[0]?.write('\r\n');
    return s;
  });
  try {
    const r = await net.send('http://any.test/hi', { method: 'POST', body: Buffer.from('x') });
    assert.equal(await r.text(), 'ok');
    assert.deepEqual(asked, ['POST /hi HTTP/1.1']);
  } finally {
    net.close();
    server.close();
  }
});
