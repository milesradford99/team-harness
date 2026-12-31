// D-102: background jobs really run in systemd. Skipped on machines without a systemd user service (containers).
// Only creates units whose names carry this temporary directory's ID, and stops all of them by that ID at the end.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { inThisNet } from '../../test/support/same-net.ts';
import { backgroundProblem, openBackground, stopBackground, trimLog } from './background.ts';

const skip = (await backgroundProblem()) ?? false;
const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'th-bg-'));
  dirs.push(d);
  return d;
};
const alive = (mark: string) => execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).includes(mark);
const later = (ms: number) => Date.now() + ms;
const port = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

async function until<T>(what: string, look: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  for (const end = later(ms); Date.now() < end; await delay(50)) {
    const got = await look();
    if (got) return got;
  }
  throw new Error(`did not happen in time: ${what}`);
}

after(async () => {
  for (const d of dirs) {
    await stopBackground(d);
    rmSync(d, { recursive: true, force: true });
  }
});

describe('D-102: background jobs in systemd', { skip, concurrency: true, timeout: 60_000 }, () => {
  const open = () => {
    const [data, dir] = [temp(), temp()];
    const jobs = openBackground(data, () => ({ probe: [] }));
    const over = (key: string) =>
      until('end', async () => {
        const s = await jobs.look(key);
        return s.state !== 'running' && s;
      });
    return { data, dir, jobs, over };
  };

  it('runs in the given directory and hands the command to the shell unchanged; the exit code and log are available; only this account can read the environment', async () => {
    const { data, dir, jobs, over } = open();
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell should expand it
    const command = 'x="a b"\necho "$PWD|${x}|%h|$$" | cut -d"|" -f1-3\necho 出错 >&2\nexit 7';
    await jobs.start({ key: 'k1', command, dir, serve: false, until: later(60_000) });
    assert.deepEqual(await over('k1'), { state: 'ended', how: 'exit', code: '7' });
    const { tail, file } = jobs.log('k1');
    assert.equal(tail, `${dir}|a b|%h\n出错`);
    assert.equal(statSync(join(data, 'bg/k1/env.sh')).mode & 0o777, 0o600);
    assert.equal(statSync(join(file, '..')).mode & 0o777, 0o700);
    assert.deepEqual(await jobs.look('none'), { state: 'gone' });
    assert.equal(await stopBackground(data), 0, 'finished jobs do not stay in the systemd list');
  });

  it("is outside this service's process group; stopping also kills descendants that left their parent and ignore SIGTERM", async () => {
    const { dir, jobs } = open();
    const mark = '86.7531';
    const command = `setsid sh -c 'trap "" TERM; while :; do sleep ${mark}; done' &\nwait`;
    await jobs.start({ key: 'k2', command, dir, serve: false, until: later(60_000) });
    await until('is running', async () => alive(`sleep ${mark}`));
    assert.deepEqual(await jobs.look('k2'), { state: 'running' });
    await jobs.stop('k2');
    assert.ok(!alive(`sleep ${mark}`));
    await jobs.stop('k2');
  });

  it('a normal shutdown counts as an interruption, not as ending by itself, so the service is started again after boot', async () => {
    const { data, dir, jobs, over } = open();
    await jobs.start({ key: 'k6', command: 'exit 0', dir, serve: true, until: later(60_000) });
    assert.deepEqual(await over('k6'), { state: 'ended', how: 'exit', code: '0' });
    // This is what systemd runs on stop; a real shutdown was tried by hand (docs/evidence.md).
    const result = join(data, 'bg/k6/result');
    const stopIn = (state: string) => {
      rmSync(result, { force: true });
      writeFileSync(join(dir, 'systemctl'), `#!/bin/sh\necho ${state}\n`, { mode: 0o755 });
      const env = { PATH: `${dir}:/usr/bin:/bin`, SERVICE_RESULT: 'success', EXIT_CODE: 'killed', EXIT_STATUS: 'TERM' };
      execFileSync('/bin/sh', [join(data, 'bg/k6/stop.sh')], { env });
      return jobs.look('k6');
    };
    assert.deepEqual(await stopIn('stopping'), { state: 'gone' });
    assert.deepEqual(await stopIn('degraded'), { state: 'ended', how: 'signal', code: 'TERM' });
  });

  it('systemd stops it at the time limit', async () => {
    const { dir, jobs, over } = open();
    await jobs.start({ key: 'k3', command: 'sleep 40', dir, serve: false, until: later(1500) });
    assert.deepEqual(await over('k3'), { state: 'ended', how: 'timeout' });
    await assert.rejects(jobs.limit('k3', later(60_000)), /没有在运行/);
  });

  it('a new expiry does not interrupt the running job, which stops at the new time; once set to run indefinitely, it is restarted after a crash even past the old limit', async () => {
    const { dir, jobs, over } = open();
    const FAR = Date.UTC(9999, 0, 1);
    const command = 'trap "echo 停; exit 3" TERM\necho 启动\nwhile [ ! -e die ]; do sleep 0.1; done\nrm die\nexit 3';
    await jobs.start({ key: 'k7', command, dir, serve: true, until: later(1500) });
    await jobs.limit('k7', FAR);
    await delay(2600);
    assert.deepEqual(await jobs.look('k7'), { state: 'running' }, 'past the old limit');
    await jobs.limit('k7', later(2000));
    await delay(600);
    assert.deepEqual(await jobs.look('k7'), { state: 'running' }, 'the new limit counts from now, not from the start');
    assert.equal(jobs.log('k7').tail, '启动', 'was not restarted');
    await jobs.limit('k7', FAR);
    writeFileSync(join(dir, 'die'), '');
    await until('started again', async () => jobs.log('k7').tail === '启动\n启动');
    await jobs.limit('k7', later(500));
    // At the limit systemd starts it once more, and the start script sees that it has expired and exits.
    assert.deepEqual(await over('k7'), { state: 'ended', how: 'exit', code: '0' });
    assert.match(jobs.log('k7').tail, /^启动\n启动\n(Terminated.*\n)?停$/);
  });

  it('service: gives the URL once the port answers, restarts after a crash, and stops trying when it keeps failing', async () => {
    const { dir, jobs, over } = open();
    const at = await port();
    writeFileSync(
      join(dir, 's.mjs'),
      `import { createServer } from 'node:http';
createServer((q, r) => { r.end('ok'); if (q.url === '/die') setTimeout(() => process.exit(3)); }).listen(${at}, '127.0.0.1');`,
    );
    const command = `echo 启动\n${inThisNet(`${process.execPath} s.mjs`)}`;
    assert.equal(await jobs.address(at), undefined);
    await jobs.start({ key: 'k4', command, dir, serve: true, until: later(60_000) });
    const found = await until('ready', () => jobs.address(at));
    assert.deepEqual(found, { url: `http://127.0.0.1:${at}`, inside: false });
    await fetch(`${found.url}/die`);
    await until('started again', async () => jobs.log('k4').tail === '启动\n启动' && !!(await jobs.address(at)));
    assert.deepEqual(await jobs.look('k4'), { state: 'running' });

    await jobs.start({ key: 'k5', command: 'echo 启动; exit 3', dir, serve: true, until: later(60_000) });
    assert.deepEqual(await over('k5'), { state: 'ended', how: 'exit', code: '3' });
    assert.equal(jobs.log('k5').tail, '启动\n启动\n启动');
  });

  it('in a virtual machine (D-122): gives the address outside only for a service that is open to other machines', async () => {
    const at = await port();
    const reach: { probe: string[]; show: string | undefined } = { probe: ['127.0.0.2'], show: '10.9.8.7' };
    const jobs = openBackground(temp(), () => reach);
    const serve = async (host: string, look: () => Promise<void>) => {
      const s = createServer();
      await new Promise<void>((done) => s.listen(at, host, done));
      await look().finally(() => s.close());
    };
    const local = { url: `http://127.0.0.1:${at}`, inside: false };
    await serve('0.0.0.0', async () => {
      assert.deepEqual(await jobs.address(at), { url: `http://10.9.8.7:${at}`, inside: true });
      reach.show = undefined;
      assert.deepEqual(await jobs.address(at), local, 'the computer outside has no network now');
      reach.show = '10.9.8.7';
    });
    await serve('127.0.0.1', async () => assert.deepEqual(await jobs.address(at), local));
  });

  it("at startup, unregistered jobs are stopped and registered ones stay; another installation's are out of reach", async () => {
    const [a, b] = [open(), open()];
    const job = { command: 'sleep 40', serve: false, until: later(60_000) };
    await a.jobs.start({ ...job, key: 'kept', dir: a.dir });
    await a.jobs.start({ ...job, key: 'lost', dir: a.dir });
    await b.jobs.start({ ...job, key: 'other', dir: b.dir });
    await a.jobs.tidy((key) => key === 'kept');
    assert.equal((await a.jobs.look('kept')).state, 'running');
    assert.notEqual((await a.jobs.look('lost')).state, 'running');
    assert.equal((await b.jobs.look('other')).state, 'running');
    assert.equal(await stopBackground(a.data), 1);
    assert.equal((await b.jobs.look('other')).state, 'running');
  });
});

it('an oversized log keeps only its tail and says that some was removed', () => {
  const file = join(temp(), 'out.log');
  writeFileSync(file, `${'旧'.repeat(100)}最后`);
  trimLog(file, 1000, 6);
  assert.equal(readFileSync(file, 'utf8').length, 102);
  trimLog(file, 100, 6);
  assert.equal(readFileSync(file, 'utf8'), '（日志过大，更早的内容已删除）\n最后');
});

it('D-102: a command that fails before systemd notes that it started has run, not failed to start', {
  skip,
}, async () => {
  const [data, dir, bin] = [temp(), temp(), temp()];
  const jobs = openBackground(data, () => ({ probe: [] }));
  // What systemd-run does when it loses that race: the command runs and is over, and it still exits with 1.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell should expand it
  writeFileSync(join(bin, 'systemd-run'), '#!/bin/sh\nPATH=${PATH#*:} systemd-run "$@"\nsleep 0.5\nexit 1\n', {
    mode: 0o755,
  });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const job = { command: 'echo why; exit 7', serve: false, until: later(60_000) };
    await jobs.start({ ...job, key: 'k9', dir });
    assert.deepEqual(await jobs.look('k9'), { state: 'ended', how: 'exit', code: '7' });
    assert.equal(jobs.log('k9').tail, 'why');
    await assert.rejects(jobs.start({ ...job, key: 'k10', dir: join(dir, 'missing') }));
  } finally {
    process.env.PATH = path;
  }
});
