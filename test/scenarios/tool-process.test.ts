// INV-17: a tool process has its own sandbox: it cannot see the data directory, the home directory or other
// credentials, connects only to declared addresses, stops when time is up and leaves nothing behind.
// srt and bubblewrap are real, without the gateway or an agent.
//
// Needs Linux, bubblewrap, socat and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, createServer as createTcp, type Server } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ToolProcess, ToolRunner } from '../../src/contracts/index.ts';
import { createToolRunner } from '../../src/executor/index.ts';
import { until } from '../support/brain.ts';
import { Lab } from '../support/lab.ts';

const lab = new Lab([], { onDisk: true });
const servers: Server[] = [];
let runner: ToolRunner;
let dataDir = '';
let tcp = '';
let http = '';
let other = '';
/** A real file in the home directory, which the tool should not be able to read. */
let secret = '';

const listen = async (s: Server) => {
  servers.push(s);
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return `127.0.0.1:${(s.address() as AddressInfo).port}`;
};

const run = (o: Partial<ToolProcess>) =>
  runner.run({
    ...{ files: [], argv: ['sh', '-c', 'true'], env: {}, connect: {}, input: '' },
    ...{ timeoutMs: 30_000, maxOutput: 100_000 },
    ...o,
  });
const sh = (script: string, o: Partial<ToolProcess> = {}) => run({ argv: ['sh', '-c', script], ...o });

before(async () => {
  await lab.start('curl');
  dataDir = lab.dir('d-');
  runner = createToolRunner(dataDir);
  tcp = await listen(createTcp((c) => c.on('data', (d) => c.end(`收到 ${d}`))));
  http = await listen(createServer((_, res) => res.end('http 通了')));
  other = await listen(createServer((_, res) => res.end('不该看到')));
  secret = join(lab.dir('home-'), 'secret.txt');
  writeFileSync(secret, 'top-secret');
  writeFileSync(join(dataDir, 'secrets.json'), '{"model":"top-secret"}');
});
after(async () => {
  for (const s of servers) s.close();
  await lab.close();
});

describe('the sandbox of a tool process (INV-17)', { timeout: 180_000 }, () => {
  it('several runners created at once do not affect each other; directories left by exited processes are cleaned up', async () => {
    const dir = lab.dir('d-');
    const left = join(dir, 't', 'c', `${(2 ** 30).toString(36)}-0`);
    mkdirSync(left, { recursive: true });
    const base = { files: [], env: {}, connect: {}, input: '', timeoutMs: 30_000, maxOutput: 1000 };
    const script = 'echo x > "$HOME/f"; sleep 2; cat "$HOME/f"';
    const slow = createToolRunner(dir, 'cli').run({ ...base, argv: ['sh', '-c', script] });
    assert.ok(!existsSync(left));
    await new Promise((r) => setTimeout(r, 1000));
    const quick = await createToolRunner(dir, 'cli').run({ ...base, argv: ['echo', '好'] });
    assert.deepEqual([quick.out, (await slow).out], ['好\n', 'x\n']);
  });

  it("the program, input, environment variables and exit code are right; the program's directory is read-only, and nothing is left afterwards", async () => {
    const files = [
      {
        path: 'main.mjs',
        content: `import { x } from './lib/x.mjs'; console.log(x, process.env.KEY, process.argv[2]);`,
      },
      { path: 'lib/x.mjs', content: `export const x = 'x';` },
      {
        path: 'go.sh',
        content: '#!/bin/sh\ncat; echo err >&2; touch new 2>/dev/null && echo 写进去了; exit 7\n',
        executable: true,
      },
    ];
    const a = await run({ files, argv: ['node', 'main.mjs', "it's"], env: { KEY: 'k' } });
    assert.deepEqual(a, { code: 0, out: "x k it's\n", err: '' });
    const b = await run({ files, argv: ['./go.sh'], input: '输入' });
    assert.deepEqual(b, { code: 7, out: '输入', err: 'err\n' });
    assert.deepEqual(readdirSync(join(dataDir, 't', 'b')), []);
  });

  it("cannot see the data directory, the home directory, other directories of the machine, the service's environment variables or outside processes", async () => {
    process.env.TH_TEST_LEAK = 'top-secret';
    const r = await sh(
      `cat ${secret} ${dataDir}/secrets.json; ls ${dataDir}; env; cat /proc/*/cmdline /proc/*/environ | tr '\\0' ' '`,
    );
    delete process.env.TH_TEST_LEAK;
    assert.doesNotMatch(r.out + r.err, /top-secret|--test/);
    assert.ok(existsSync(secret) && secret.startsWith(homedir()));
    // Of the machine, only the system directories. Not /opt: on CI machines Node.js is there, which is opened.
    const { out } = await sh('ls -A /run /var /mnt /srv 2>/dev/null | grep -v ":$"; ls /usr | grep -x bin');
    assert.equal(out.trim(), 'bin');
  });

  it('connects to declared TCP and HTTP addresses, and never to undeclared ones', async () => {
    const connect = { DB: tcp, API: http };
    const dial = `const s = require('net').connect(process.env.DB_PORT, process.env.DB_HOST, () => s.write('你好')); s.pipe(process.stdout)`;
    const a = await run({ argv: ['node', '-e', dial], connect });
    assert.equal(a.out, '收到 你好', a.err);
    const b = await sh(
      'touch "$TMPDIR/x" && curl -s --noproxy "" "http://$API_ADDR/"; curl -s "http://$API_HOST:$API_PORT/"; echo "$DB_ADDR"',
      {
        connect,
      },
    );
    assert.equal(b.out, `http 通了http 通了${tcp}\n`);
    const c = await sh(
      `curl -s --noproxy '' http://${other}/; curl -s --noproxy '*' http://${other}/; curl -s -p --noproxy '' http://${other}/; ` +
        `curl -s -m 5 --socks5-hostname "\${ALL_PROXY#*://}" http://${other}/; curl -s -m 5 https://example.com/`,
      { connect },
    );
    assert.doesNotMatch(c.out, /不该看到|Example Domain/);
  });

  it('declared as *.domain: allows only hosts under it and the stated ports', async () => {
    // None of the domains exist: allowed ones stop at resolving, and the others are blocked before that.
    const urls = ['a.corp.invalid:8443', 'corp.invalid:8443', 'evilcorp.invalid:8443', 'a.corp.invalid:9000'];
    const script = urls.map((u) => `curl -s -m 20 -o /dev/null -w '%{http_code} ' http://${u}/`).join('; ');
    const { out } = await sh(script, { connect: { CLOUD: '*.corp.invalid:8443' } });
    assert.equal(out, '502 403 403 403 ');
  });

  it('stops when time is up or there is too much output, and processes left in the background go too', async () => {
    const started = Date.now();
    const slow = await sh('echo 开始; sleep 60 & sleep 60', { timeoutMs: 1500 });
    assert.deepEqual([slow.code, slow.stopped, slow.out], [null, 'timeout', '开始\n']);
    assert.ok(Date.now() - started < 15_000);
    const loud = await sh('yes', { maxOutput: 5000 });
    assert.deepEqual([loud.stopped, loud.out.length], ['output', 5000]);
  });

  it('old programs are deleted only after 30 days without use, so a rollback needs no download; ones in use are kept however long', () => {
    const home = join(lab.dir('d-'), 'programs');
    for (const [name, days] of [
      ['using', 90],
      ['old', 31],
      ['recent', 29],
    ] as const) {
      mkdirSync(join(home, name), { recursive: true });
      const at = new Date(Date.now() - days * 86_400_000);
      utimesSync(join(home, name), at, at);
    }
    createToolRunner(join(home, '..')).tidy([{ url: 'https://x.corp/a.tgz', sha256: 'using' }]);
    assert.deepEqual(readdirSync(home).sort(), ['recent', 'using']);
  });

  it('when the service is killed, the tool process goes too (INV-09)', async () => {
    const mark = `th-orphan-${process.pid}`;
    const index = new URL('../../src/executor/index.ts', import.meta.url).href;
    const p = { files: [], argv: ['sh', '-c', `: ${mark}; sleep 61; true`], env: {}, connect: {}, input: '' };
    const code = `import { createToolRunner } from '${index}';
      createToolRunner(${JSON.stringify(lab.dir('d-'))}).run(${JSON.stringify({ ...p, timeoutMs: 60_000, maxOutput: 1000 })});`;
    const service = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
    const left = () =>
      readdirSync('/proc').filter((d) => {
        try {
          return (
            /^\d+$/.test(d) && Number(d) !== service.pid && readFileSync(`/proc/${d}/cmdline`, 'utf8').includes(mark)
          );
        } catch {
          return false;
        }
      }).length;
    await until(() => left() > 0, 20_000, 'the tool starts running');
    service.kill('SIGKILL');
    await until(() => left() === 0, 5000, 'every tool process exits');
  });
});
