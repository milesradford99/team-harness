// The proxy for the virtual machine (D-122), with real connections: the proxy of the computer and the servers are here.
import assert from 'node:assert/strict';
import { createServer as createHttp, request } from 'node:http';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { after, before, beforeEach, it } from 'node:test';
import { exit, isOwn, localPorts, Way } from './way.ts';

const listen = (s: Server) =>
  new Promise<number>((done) => s.listen(0, '127.0.0.1', () => done((s.address() as { port: number }).port)));

/** What the proxy of the computer was asked for, with the login. */
let asked: string[] = [];
let settings: Record<string, string> = {};
const vpnSockets = new Set<Socket>();
const vpn = createHttp((q, r) => {
  asked.push(`${q.method} ${q.url} ${q.headers['proxy-authorization'] ?? ''}`.trim());
  r.end('through the proxy');
}).on('connect', (q, s: Socket) => {
  asked.push(`CONNECT ${q.url} ${q.headers['proxy-authorization'] ?? ''}`.trim());
  if (q.url === 'refused.example:1') return void s.end('HTTP/1.1 407 No\r\n\r\n');
  vpnSockets.add(s);
  const out = connect(echoPort, '127.0.0.1', () => s.write('HTTP/1.1 200 OK\r\n\r\n'));
  out.pipe(s).pipe(out);
  s.on('close', () => out.destroy()).on('error', () => {});
});
// Answers only when the other side has said everything.
const echo = createServer({ allowHalfOpen: true }, (s) => s.on('error', () => {}).pipe(s));
const web = createHttp((q, r) => {
  let body = '';
  q.on('data', (b) => {
    body += b;
  }).on('end', () =>
    r.writeHead(201, { 'x-a': 'b' }).end(`${q.method} ${q.url} ${q.headers['proxy-authorization']} ${body}`),
  );
});
// Here everything is on 127.0.0.1, so another address plays this computer.
let address = '192.168.1.5';
const way = new Way({ proxy: async () => settings, own: (a) => a === '127.0.0.9', exit: async () => address });
let [port, vpnPort, echoPort, webPort] = [0, 0, 0, 0];

before(async () => {
  [vpnPort, echoPort, webPort, port] = await Promise.all([listen(vpn), listen(echo), listen(web), way.listen(0)]);
});
after(async () => {
  await way.close();
  for (const s of vpnSockets) s.destroy();
  for (const s of [vpn, echo, web]) s.close();
});
beforeEach(() => {
  asked = [];
});

const set = async (proxy: string) => {
  settings = proxy ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy } : {};
  // It asks again after a second.
  await new Promise((done) => setTimeout(done, 1050));
};
const tunnel = (to: string) =>
  new Promise<Socket>((done, failed) => {
    const q = request({ host: '127.0.0.1', port, method: 'CONNECT', path: to });
    q.once('error', failed).once('response', (r) => failed(new Error(`${r.statusCode}`)));
    q.once('connect', (r, s) => (r.statusCode === 200 ? done(s) : failed(new Error(`${r.statusCode}`)))).end();
  });
const says = (s: Socket, text: string) =>
  new Promise<string>((done) => {
    s.once('data', (b) => done(String(b))).once('close', () => done('closed'));
    s.write(text);
  });

it('a connection takes the way that the computer has when it is made', async () => {
  await set(`http://u%40x:p@127.0.0.1:${vpnPort}`);
  const old = await tunnel('open.example:443');
  assert.equal(await says(old, 'a'), 'a');
  const login = `Basic ${Buffer.from('u@x:p').toString('base64')}`;
  assert.deepEqual(asked, [`CONNECT open.example:443 ${login}`], 'the name is left to the proxy');
  await set('');
  const direct = await tunnel(`127.0.0.1:${echoPort}`);
  assert.deepEqual([await says(direct, 'b'), await says(old, 'c'), asked.length], ['b', 'c', 1]);
  // Whoever has said everything still gets the whole answer.
  const all = new Promise<string>((done) => {
    let got = '';
    direct.on('data', (b) => {
      got += b;
    });
    direct.on('end', () => done(got));
  });
  direct.end('x'.repeat(300_000));
  assert.equal((await all).length, 300_000);
  old.destroy();
});

it('ends connections that took a way the computer no longer has, although nobody closed them', async () => {
  const ended = (s: Socket) => new Promise<string>((done) => s.once('close', () => done('ended')));
  const here = `127.0.0.1:${echoPort}`;
  const stays = async (s: Socket) => {
    await way.look();
    return says(s, 'still');
  };
  // The proxy is switched off as a whole: it no longer passes anything on, but keeps its connections open.
  await set(`http://127.0.0.1:${vpnPort}`);
  const through = await tunnel('open.example:443');
  assert.equal(await stays(through), 'still');
  for (const v of vpnSockets) v.unpipe().pause();
  let over = ended(through);
  await set('');
  await way.look();
  assert.equal(await over, 'ended');
  // The network card of a VPN goes away, also when no proxy is set.
  address = '198.18.0.1';
  await set('');
  const direct = await tunnel(here);
  assert.equal(await stays(direct), 'still');
  // No network for a moment, as after sleeping, is no other way.
  address = '';
  await set('');
  assert.equal(await stays(direct), 'still');
  over = ended(direct);
  address = '192.168.1.5';
  await set('');
  const fresh = await tunnel(here);
  await way.look();
  assert.deepEqual([await over, await stays(fresh)], ['ended', 'still']);
  fresh.destroy();
});

it('knows the address this computer goes out from', async () => {
  const address = await exit();
  assert.ok(address === '' || !/^(127|0)\./.test(address), address);
});

it('when the proxy of the computer has gone, connections end at once, and new ones fail until it is switched off', async () => {
  await set(`http://127.0.0.1:${vpnPort}`);
  const s = await tunnel('open.example:443');
  const closed = new Promise((done) => s.once('close', done));
  for (const v of vpnSockets) v.destroy();
  await closed;
  await assert.rejects(tunnel('refused.example:1'), /502/);
  await set('http://127.0.0.1:1');
  await assert.rejects(tunnel('open.example:443'), /502/);
  await set('');
  (await tunnel(`127.0.0.1:${echoPort}`)).destroy();
});

it('passes on requests without TLS, both ways', async () => {
  const get = (url: string, method = 'GET', body = '') =>
    new Promise<string>((done, failed) => {
      const headers = { 'proxy-authorization': 'mine' };
      const q = request({ host: '127.0.0.1', port, method, path: url, headers }, async (r) => {
        done(`${r.statusCode} ${r.headers['x-a']} ${(await r.toArray()).join('')}`);
      });
      q.once('error', failed).end(body);
    });
  await set('');
  assert.equal(await get(`http://127.0.0.1:${webPort}/a?b=c`, 'POST', 'body'), '201 b POST /a?b=c undefined body');
  assert.match(await get('http://127.0.0.9/'), /^403/);
  assert.match(await get('/etc/passwd'), /^403/);
  assert.match(await get('http://127.0.0.1:1/'), /^502/);
  await set(`http://127.0.0.1:${vpnPort}`);
  assert.equal(await get('http://archive.example/x'), '200 undefined through the proxy');
  assert.deepEqual(asked, ['GET http://archive.example/x']);
});

it('INV-20: no way to this computer itself, however it is written, with or without a proxy', async () => {
  const own = ['10.1.1.5', 'fd00::5'];
  const yes = ['127.0.0.1', '127.8.8.8', '0.0.0.0', '::', '::1', '10.1.1.5', 'fd00::5', 'fe80::1', '::ffff:127.0.0.1'];
  assert.deepEqual(
    yes.filter((a) => !isOwn(a, own)),
    [],
  );
  assert.deepEqual(
    ['10.1.1.6', 'fd00::6', '8.8.8.8', '198.18.0.9'].filter((a) => isOwn(a, own)),
    [],
  );

  const real = new Way({ proxy: async () => settings });
  const at = port;
  port = await real.listen(0);
  try {
    const ways = ['127.0.0.1', '127.1', '2130706433', '0x7f.1', '0', '[::1]', '[::ffff:127.0.0.1]', 'localhost'];
    for (const proxy of ['', `http://127.0.0.1:${vpnPort}`]) {
      await set(proxy);
      for (const host of [...ways, 'LOCALHOST.', 'a.localhost'])
        await assert.rejects(tunnel(`${host}:${echoPort}`), /403/, host);
    }
    assert.deepEqual(asked, []);
  } finally {
    port = at;
    await real.close();
  }
});

it('a name that leads to this computer is refused too', async () => {
  // Many systems have their own name for a 127.… in /etc/hosts; where that is not so, there is nothing to try.
  const named = new Way({ proxy: async () => ({}), own: (a) => a.startsWith('127.') || a === '::1' });
  const { hostname } = await import('node:os');
  const at = port;
  port = await named.listen(0);
  try {
    const own = await import('node:dns/promises').then((d) => d.lookup(hostname()).catch(() => undefined));
    if (own?.address.startsWith('127.')) await assert.rejects(tunnel(`${hostname()}:${echoPort}`), /403/);
  } finally {
    port = at;
    await named.close();
  }
});

it('says which port is taken, and can try again', async () => {
  const other = new Way({ proxy: async () => ({}) });
  await assert.rejects(other.listen(port), new RegExp(`${port}`));
  assert.ok(await other.listen(0));
  await other.close();
});

it('only the ports of proxies on this computer are let through for the network line', () => {
  const ports = (at: string) => localPorts({ HTTPS_PROXY: at, HTTP_PROXY: at });
  const seen = ['http://127.0.0.1:7890', 'http://localhost:1', 'http://u:p@[::1]:2/', 'http://10.0.0.7:7890', 'x'];
  assert.deepEqual(seen.map(ports), [[7890], [1], [2], [], []]);
  assert.deepEqual(localPorts({ HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:2' }), [1, 2]);
});
