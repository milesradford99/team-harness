// The proxy that swaps credentials in direct mode (D-86). It uses interfaces srt does not document, so this confirms
// they still work after upgrading srt.
// Takes the whole path: curl → splitter → open TLS, ask the gateway, change headers → encrypt again → target.
// - INV-01: the agent sends a placeholder and the target gets the real credential; INV-11: the request body does not
//   change by a byte; refusals give a clear reason;
// - hosts that are not connected are not opened, so their own certificate is seen; certificates this machine trusts in
//   addition are still accepted after opening.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import type { EgressVerdict } from '../../src/contracts/index.ts';
import { createSwapper } from '../../src/executor/index.ts';
import { type Splitter, startSplitter } from '../../src/gateway/index.ts';
import { MockForge } from '../support/mock-forge.ts';

const TOKEN = `thsecret_${randomBytes(12).toString('hex')}`;
const dirs = ['team-', 'other-', 'swap-'].map((d) => mkdtempSync(join(tmpdir(), d)));
const team = new MockForge(dirs[0] as string, TOKEN, { kind: 'logs' });
const other = new MockForge(dirs[1] as string, TOKEN, { kind: 'logs' });
const asked: { who: string; url: string; auth: string | undefined }[] = [];
let splitter: Splitter;
let trust = '';

before(async () => {
  await Promise.all([team.start(), other.start()]);
  const swapper = await createSwapper({
    dir: join(dirs[2] as string, 'direct'),
    trusted: [team.caFile, '/no/such/file'],
    has: (host, port) => `${host}:${port}` === team.host,
    judge: async (who, q): Promise<EgressVerdict> => {
      asked.push({ who, url: q.url, auth: q.headers.authorization });
      if (new URL(q.url).pathname.startsWith('/no')) return { action: 'deny', reason: '不在允许的范围内' };
      const setHeaders: [string, string][] = [['authorization', `Bearer ${TOKEN}`]];
      return { action: 'allow', removeHeaders: ['authorization'], setHeaders };
    },
  });
  trust = swapper.trust;
  splitter = await startSplitter({ team: swapper, env: () => ({}) });
});
after(async () => {
  splitter.close();
  await Promise.all([team.stop(), other.stop()]);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const curl = (...args: string[]) =>
  new Promise<string>((done) => {
    const all = [
      '-sS',
      '-m',
      '20',
      '-x',
      splitter.url('t7'),
      '--proxy-header',
      'x: y',
      '-H',
      'authorization: Bearer fake',
    ];
    execFile('curl', [...all, ...args], { env: { PATH: process.env.PATH } }, (_, out, err) => done(out + err));
  });

it('INV-01, INV-11: the header gets the real credential, the body stays the same, and it knows which turn it was', async () => {
  const body = randomBytes(300_000);
  const file = join(dirs[2] as string, 'body');
  writeFileSync(file, body);
  const said = await curl('--cacert', trust, '--data-binary', `@${file}`, `${team.url}/orders/_search`);
  assert.equal(JSON.parse(said).sha256, createHash('sha256').update(body).digest('hex'), said);
  assert.deepEqual(asked.at(-1), { who: 't7', url: `${team.url}/orders/_search`, auth: 'Bearer fake' });
});

it('a refused request is not sent, and the agent is told why', async () => {
  const before = team.requests.length;
  assert.match(await curl('--cacert', trust, `${team.url}/no/_search`), /不在允许的范围内/);
  assert.equal(team.requests.length, before);
});

it('a host that is not connected is not opened: its own certificate, and headers pass unchanged', async () => {
  const n = asked.length;
  assert.match(await curl('--cacert', trust, `${other.url}/x/_search`), /certificate|SSL/i, 'not issued here');
  assert.match(await curl('--cacert', other.caFile, `${other.url}/x/_search`), /需要认证/);
  assert.equal(asked.length, n);
});
