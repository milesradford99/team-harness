// Contract tests (D-77): the splitter sends the providers' domains through the line and everything else through the
// machine's own proxy settings; nobody can use it without the token.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { type AddressInfo, connect, type createServer as tcpServer } from 'node:net';
import { after, before, it } from 'node:test';
import { type Splitter, startSplitter } from './splitter.ts';

/** Answers with who it is, the address it saw and the proxy token. */
const site = createServer((q, r) => r.end(`site ${q.url} ${q.headers['proxy-authorization'] ?? '-'}`));
/** Company proxy: can tunnel and can forward plain requests; both lead to site. */
const corp = createServer((q, r) => r.end(`corp ${q.url} ${q.headers['proxy-authorization'] ?? '-'}`));
const tunnels: string[] = [];
let split: Splitter;
let port = 0;
let broken: Error | undefined;
let heard = 0;

const listen = async (s: ReturnType<typeof tcpServer>) => {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return (s.address() as AddressInfo).port;
};

before(async () => {
  port = await listen(site);
  corp.on('connect', (q, c) => {
    tunnels.push(`${q.url} ${q.headers['proxy-authorization']}`);
    c.write('HTTP/1.1 200 OK\r\n\r\n');
    c.pipe(connect(port, '127.0.0.1')).pipe(c);
  });
  const env = {
    HTTPS_PROXY: `http://me:p%40ss@127.0.0.1:${await listen(corp)}`,
    http_proxy: `http://127.0.0.1:${(corp.address() as AddressInfo).port}`,
    NO_PROXY: 'skip.test,.anthropic.com,localhost',
  };
  split = await startSplitter({
    line: {
      dial: async (host) => {
        tunnels.push(`line ${host}`);
        return connect(port, '127.0.0.1');
      },
      ready: async () => {
        if (broken) throw broken;
      },
      heard: () => heard++,
      domains: ['claude.ai', 'anthropic.com', 'http-intake.logs.us5.datadoghq.com'],
    },
    env: () => env,
  });
});
after(() => {
  split.close();
  for (const s of [site, corp]) {
    s.closeAllConnections();
    s.close();
  }
});

const basic = (who: string) => {
  const u = new URL(split.url(who));
  return { 'proxy-authorization': `Basic ${Buffer.from(`${u.username}:${u.password}`).toString('base64')}` };
};

/** Tunnels through the splitter and sends a plain request inside. */
async function tunnel(to: string, headers: Record<string, string> = basic('t1')) {
  const at = new URL(split.url('x'));
  const req = request({ host: '127.0.0.1', port: at.port, method: 'CONNECT', path: to, headers }).end();
  const [res, socket] = await once(req, 'connect');
  if (res.statusCode !== 200) {
    socket.destroy();
    return res.statusCode;
  }
  const inner = request({ createConnection: () => socket, path: '/in' }).end();
  const [r] = await once(inner, 'response');
  return String(await r.setEncoding('utf8').toArray()).trim();
}
async function plain(url: string) {
  const at = new URL(split.url('x'));
  const req = request({ host: '127.0.0.1', port: at.port, path: url, headers: basic('t1') }).end();
  const [r] = await once(req, 'response');
  return String(await r.setEncoding('utf8').toArray());
}

it("providers' domains use the line even when listed in NO_PROXY; lookalike domains do not", async () => {
  tunnels.length = 0;
  for (const h of ['api.anthropic.com:443', 'CLAUDE.AI.:443', 'evilclaude.ai:443']) await tunnel(h);
  assert.deepEqual(tunnels.slice(0, 2), ['line api.anthropic.com', 'line claude.ai']);
  assert.match(tunnels[2] ?? '', /^evilclaude\.ai:443 Basic /);
  assert.deepEqual(split.direct(), ['evilclaude.ai']);
});

it("everything else goes as before: through the company proxy with its own password, or directly when in NO_PROXY; the splitter's own token never leaves", async () => {
  tunnels.length = 0;
  await tunnel('example.com:443');
  assert.deepEqual(tunnels, [`example.com:443 Basic ${Buffer.from('me:p@ss').toString('base64')}`]);
  assert.equal(await tunnel(`localhost:${port}`), 'site /in -');
  assert.equal(tunnels.length, 1);
  assert.equal(await plain('http://example.com/a?b=1'), 'corp http://example.com/a?b=1 -');
  assert.equal(await plain(`http://localhost:${port}/a?b=1`), 'site /a?b=1 -');
});

it('refuses requests with no token or a wrong one', async () => {
  assert.equal(await tunnel('api.anthropic.com:443', {}), 407);
  const wrong = { 'proxy-authorization': `Basic ${Buffer.from('t1:x').toString('base64')}` };
  assert.equal(await tunnel('example.com:443', wrong), 407);
});

it('records per turn whether a model request came, not counting telemetry; when the line is disabled it refuses instead of taking another way', async () => {
  await tunnel('http-intake.logs.us5.datadoghq.com:443', basic('t7'));
  assert.equal(split.used('t7'), false);
  await tunnel('api.anthropic.com:443', basic('t8'));
  assert.deepEqual([split.used('t7'), split.used('t8'), split.used('t8')], [false, true, false]);
  tunnels.length = 0;
  broken = new Error('The network line is down: x');
  assert.equal(await tunnel('api.anthropic.com:443'), 502);
  assert.deepEqual(tunnels, []);
  broken = undefined;
});

it('remembers per turn that the line failed, until an answer comes through; telemetry and requests that do not use the line do not count', async () => {
  broken = new Error('The network line is down: x');
  await tunnel('http-intake.logs.us5.datadoghq.com:443', basic('t9'));
  assert.equal(split.trouble('t9'), undefined);
  await tunnel('api.anthropic.com:443', basic('t9'));
  assert.equal(split.trouble('t9'), broken);
  assert.equal(split.trouble('t10'), undefined);
  heard = 0;
  await tunnel('example.com:443', basic('t9'));
  assert.deepEqual([heard, split.trouble('t9')], [0, broken]);
  broken = undefined;
  await tunnel('api.anthropic.com:443', basic('t9'));
  assert.deepEqual([heard, split.trouble('t9')], [1, undefined]);
});
