// INV-21: the process that looks after Chrome only listens to requests with the token. Chrome is fake here and only
// says yes; the real one is in the scenario tests browser and site-login.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { keeperIn } from './browser-start.ts';

const dir = mkdtempSync(join(tmpdir(), 'th-keeper-'));
const home = join(dir, 'home');
const file = join(dir, 'chrome');
writeFileSync(
  file,
  `#!${process.execPath}
const { createReadStream, writeSync } = require('node:fs');
let rest = '';
createReadStream(null, { fd: 3 }).on('data', (d) => {
  const all = (rest + d).split('\\0');
  rest = all.pop();
  for (const m of all.map((x) => JSON.parse(x))) {
    if (m.method === 'Browser.close') process.exit();
    writeSync(4, JSON.stringify({ id: m.id, result: { targetId: 't', sessionId: 's' } }) + '\\0');
  }
});
`,
  { mode: 0o755 },
);
const keeper = keeperIn(home, file);
after(async () => {
  const at = keeper.now();
  if (at) await keeper.ask(at, 'stop').catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

it('no token, a wrong token or anything but POST looks like an address that does not exist; only this account can read the token', async () => {
  const at = await keeper.reach();
  assert.equal(statSync(join(home, 'at.json')).mode & 0o777, 0o600);
  const send = async (authorization?: string, method = 'POST', what = 'open') => {
    const headers = authorization ? { authorization } : undefined;
    const body = method === 'POST' ? JSON.stringify({ hosts: ['a.test'] }) : undefined;
    const res = await fetch(`http://127.0.0.1:${at.port}/${what}`, { method, headers, body });
    return [res.status, await res.text()] as const;
  };
  const right = `Bearer ${at.secret}`;
  assert.deepEqual(await send(), [404, '']);
  assert.deepEqual(await send(`Bearer ${'x'.repeat(at.secret.length)}`), [404, '']);
  assert.deepEqual(await send(right, 'GET'), [404, '']);
  assert.deepEqual(await send(right, 'POST', 'other'), [404, '']);
  const [status, said] = await send(right);
  assert.equal(status, 200);
  assert.match(said, /^{"id":"[\w-]{32}"}$/);
});

it('the service and the admin console share one; stopping it removes the record; running it directly does not work', async () => {
  const [a, b] = await Promise.all([keeper.reach(), keeper.reach()]);
  assert.equal(a.port, b.port);
  await keeper.ask(a, 'stop');
  for (let i = 0; i < 100 && existsSync(join(home, 'at.json')); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(keeper.now(), undefined);
  const program = fileURLToPath(new URL('./browser-keeper.ts', import.meta.url));
  const alone = spawnSync(process.execPath, [program, home, file], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(alone.status, 2);
  assert.match(alone.stderr, /只能由 Team Harness 启动/);
});
