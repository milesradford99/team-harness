// Rules for the small local model (D-114): a broken download resumes, wrong content is not used; which machines cannot
// run it; it runs only while a bot uses it, and stops when unused or when the service is gone.
// Uses fake files and programs on this machine: no network, no model download.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchPiece, modelFile, runnerDir, whyNotLocal } from './local-model.ts';
import { answering, keepLocal, savedLocal, saveLocal } from './local-model-run.ts';
import type { Settings } from './settings.ts';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'th-local-'));
});
/** Closes the sites of a test. Not `using`: Node 22 does not know it. */
const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
  rmSync(dir, { recursive: true, force: true });
});

const until = async (ready: () => boolean | Promise<boolean>, what: string) => {
  for (const end = Date.now() + 8000; Date.now() < end; await delay(50)) if (await ready()) return;
  assert.fail(`did not happen in time: ${what}`);
};

describe('downloading', () => {
  const body = Buffer.from('0123456789'.repeat(1000));
  const sha256 = createHash('sha256').update(body).digest('hex');
  const o = { signal: new AbortController().signal, onBytes: () => {} };
  /**
   * Redirects to a download node first, like the real sites. cut breaks off a full download after that many bytes; slow
   * delays the answer by that many milliseconds; length is whether the size is stated.
   */
  async function site({ cut = 0, slow = 0, status = 200, length = true } = {}) {
    const ranges: (string | undefined)[] = [];
    const server = createServer(async (req, res) => {
      if (req.url === '/moved') return res.writeHead(302, { location: '/model' }).end();
      const { range } = req.headers;
      await delay(slow);
      if (status !== 200) return res.writeHead(status).end();
      // The small piece used to compare speed.
      if (range?.startsWith('bytes=0-')) return res.writeHead(206).end(body);
      ranges.push(range);
      const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0);
      res.writeHead(from ? 206 : 200, length ? { 'content-length': body.length - from } : {});
      if (!cut) return res.end(body.subarray(from));
      res.write(body.subarray(from, cut), () => setTimeout(() => res.destroy(), 50));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/moved`;
    closing.push(() => server.close().closeAllConnections());
    return { url, ranges };
  }

  it('uses the fastest address; when it breaks, another one resumes from the same point instead of starting over; a finished file is not downloaded again', async () => {
    const slow = await site({ slow: 200 });
    const fast = await site({ cut: 5000 });
    const file = join(dir, 'model');
    const piece = { urls: [slow.url, fast.url], sha256, size: body.length };
    await fetchPiece(piece, file, o);
    assert.deepEqual(readFileSync(file), body);
    assert.deepEqual([fast.ranges, slow.ranges], [[undefined], ['bytes=5000-']]);
    await fetchPiece(piece, file, o);
    assert.equal(slow.ranges.length, 1);
  });

  it('when some addresses fail, the rest are used; when all fail, they are named', async () => {
    const bad = await site({ status: 403 });
    const good = await site({ slow: 100 });
    const piece = { urls: [bad.url, good.url], sha256, size: body.length };
    await fetchPiece(piece, join(dir, 'a'), o);
    assert.equal(good.ranges.length, 1);
    await assert.rejects(
      fetchPiece({ ...piece, urls: [bad.url] }, join(dir, 'b'), o),
      /无法连接 127\.0\.0\.1.*HTTP 403/,
    );
  });

  it('no proxy when a direct connection works; the proxy only when it does not', async () => {
    const s = await site();
    const asked: string[] = [];
    // Receives full URLs and passes them all to that site.
    const proxy = createServer(async (req, res) => {
      const { pathname } = new URL(req.url ?? '');
      asked.push(pathname);
      const { range } = req.headers;
      const r = await fetch(new URL(pathname, s.url), { headers: range ? { range } : {} });
      res.writeHead(r.status).end(Buffer.from(await r.arrayBuffer()));
    }).listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const at = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const before = { ...process.env };
    for (const k of ['NO_PROXY', 'no_proxy']) delete process.env[k];
    for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) process.env[k] = at;
    try {
      const piece = { urls: [s.url], sha256, size: body.length };
      await fetchPiece(piece, join(dir, 'a'), o);
      assert.deepEqual(asked, []);
      await fetchPiece({ ...piece, urls: ['http://unreachable.invalid/model'] }, join(dir, 'b'), o);
      assert.deepEqual(asked, ['/model', '/model']);
    } finally {
      process.env = before;
      proxy.close();
    }
  });

  it('a transfer that ends normally but has the wrong size stops after a few tries instead of downloading forever', async () => {
    for (const length of [true, false]) {
      for (const size of [body.length - 1, body.length + 1]) {
        const s = await site({ length });
        const all = { ...o, signal: AbortSignal.timeout(3000) };
        const file = join(dir, `${length}${size}`);
        await assert.rejects(fetchPiece({ urls: [s.url], sha256, size }, file, all), /大小与预期不一致/);
        assert.equal(s.ranges.length, 5);
        // The other side stated the size, so it is known to be wrong without downloading.
        assert.equal(existsSync(`${file}.part`), !length);
      }
    }
  });

  it('content that does not match is deleted and never used', async () => {
    const s = await site();
    const file = join(dir, 'model');
    await assert.rejects(fetchPiece({ urls: [s.url], sha256: 'x', size: body.length }, file, o), /校验未通过/);
    assert.deepEqual([existsSync(file), existsSync(`${file}.part`)], [false, false]);
  });
});

it('says why when there is too little memory or the system is not supported', () => {
  assert.match(whyNotLocal(dir, { memory: 8e9, on: 'linux-x64' }) ?? '', /需要 16 GB 内存，这台机器只有 8 GB/);
  assert.match(whyNotLocal(dir, { memory: 32e9, on: 'linux-riscv64' }) ?? '', /不支持这台机器的处理器/);
});

describe('running', () => {
  /** A fake llama-server: no graphics card, so it fails without --device none; a wrong token gets no answer. */
  const FAKE = `#!/usr/bin/env node
const a = process.argv;
if (!a.includes('--device')) process.exit(1);
require('node:fs').writeFileSync(__dirname + '/pid', String(process.pid));
require('node:http').createServer((q, r) => {
  r.statusCode = q.url === '/health' || q.headers['x-api-key'] === process.env.LLAMA_API_KEY ? 200 : 401;
  r.end();
}).listen(Number(a[a.indexOf('--port') + 1]), '127.0.0.1');
`;
  let port = 0;
  beforeEach(async () => {
    mkdirSync(runnerDir(dir), { recursive: true });
    writeFileSync(join(runnerDir(dir), 'llama-server'), FAKE, { mode: 0o755 });
    writeFileSync(modelFile(dir), '');
    const s = createServer().listen(0, '127.0.0.1');
    await once(s, 'listening');
    port = (s.address() as AddressInfo).port;
    s.close();
    await once(s, 'close');
    saveLocal(dir, { account: 'local', port });
  });
  const using = (account: string) => {
    const accounts = { [account]: { type: 'key', name: account, url: `http://127.0.0.1:${port}`, auth: 'x-api-key' } };
    return { channel: 'feishu', accounts, model: { account, name: 'm' } } as unknown as Settings;
  };

  it('runs while a bot uses it, falls back to the CPU when the graphics card fails, and starts again after it exits; stops when the bot changes models', async () => {
    let settings = using('local');
    const stop = keepLocal({
      ...{ dataDir: dir, settings: () => settings, key: () => 'k', log: () => {} },
      everyMs: 50,
    });
    await until(() => savedLocal(dir)?.cpu === true, 'starts, and remembers to use the CPU from now on');
    assert.equal(await answering(port, 'k'), true);
    assert.equal(await answering(port, 'other'), false);
    const pid = () => Number(readFileSync(join(runnerDir(dir), 'pid'), 'utf8'));
    const first = pid();
    process.kill(first, 'SIGKILL');
    await until(async () => pid() !== first && (await answering(port, 'k')), 'starts again');
    settings = using('other');
    await until(async () => !(await answering(port, 'k')), 'stops');
    await stop();
  });

  it('the model process does not outlive a service that was killed', async () => {
    const run = new URL('./local-model-run.ts', import.meta.url).href;
    const code = `const m = await import(${JSON.stringify(run)}); await m.startLocal(${JSON.stringify(dir)}, 'k'); console.log('on'); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
    await once(child.stdout, 'data');
    assert.equal(await answering(port, 'k'), true);
    child.kill('SIGKILL');
    await until(async () => !(await answering(port, 'k')), 'the model process exits');
  });
});
