// Channel contract (INV-10): when the brain can go out only through an HTTP proxy, Feishu's API and long connection
// both use it, and messages arrive as usual.
// The domain open.feishu.test does not resolve, so only the proxy can reach the mock and anything that skips the proxy
// cannot connect.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import tls from 'node:tls';
import { createFeishuChannel } from '../../src/channels/index.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';

const HOST = 'open.feishu.test';
const dir = mkdtempSync(join(tmpdir(), 'th-proxy-'));
const cleanups: (() => void)[] = [() => rmSync(dir, { recursive: true, force: true })];
after(() => {
  for (const c of cleanups.reverse()) c();
});

const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => s.close());
  return (s.address() as AddressInfo).port;
};

it('INV-10: the Feishu long connection is made through HTTPS_PROXY, and messages arrive as usual', {
  timeout: 30_000,
}, async () => {
  const feishu = await MockFeishu.start();
  cleanups.push(() => feishu.close());
  feishu.members.set('oc_team', [['ou_pm', 'pm-bob']]);

  const [key, cert] = [join(dir, 'k.pem'), join(dir, 'c.pem')];
  const subject = ['-subj', `/CN=${HOST}`, '-addext', `subjectAltName=DNS:${HOST}`];
  const make = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', cert];
  execFileSync('openssl', [...make, ...subject], { stdio: 'ignore' });
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), readFileSync(cert, 'utf8')]);

  // A TLS layer in front of the mock, and in front of that a proxy that accepts only CONNECT.
  const front = tls.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (c) => {
    const up = connect(Number(new URL(feishu.url).port), '127.0.0.1');
    c.pipe(up).pipe(c);
    for (const s of [c, up]) s.on('error', () => s.destroy());
  });
  const frontPort = await listen(front);
  const tunnels: string[] = [];
  const proxy = createServer().on('connect', (req, c) => {
    tunnels.push(req.url ?? '');
    const up = connect(frontPort, '127.0.0.1', () => c.write('HTTP/1.1 200 OK\r\n\r\n'));
    c.pipe(up).pipe(c);
    for (const s of [c, up]) s.on('error', () => s.destroy());
  });
  const proxyPort = await listen(proxy);

  feishu.publicUrl = `https://${HOST}`;
  const before = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxyPort}`;
  cleanups.push(() => {
    if (before === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = before;
  });

  const channel = createFeishuChannel({
    appId: APP_ID,
    appSecret: APP_SECRET,
    domain: feishu.publicUrl,
    log: () => {},
    tuning: { timeoutMs: 3000, retries: 0, handshakeTimeoutMs: 3000 },
  });
  cleanups.push(() => void channel.stop());
  const got = Promise.withResolvers<string>();
  await channel.start({
    message: (m) => got.resolve(m.text),
    posted: () => {},
    click: () => ({ ok: false, text: '' }),
  });
  assert.equal(feishu.connections, 1, 'the long connection is up');
  feishu.say({ chat: 'oc_team', user: 'ou_pm', text: '这是什么原因？', mention: true });
  assert.equal(await got.promise, '这是什么原因？');
  assert.ok(tunnels.length >= 2 && tunnels.every((t) => t === `${HOST}:443`), `all through the proxy: ${tunnels}`);
});
