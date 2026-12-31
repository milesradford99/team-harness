// Contract tests for background jobs (D-102): registering, waking up, time limits, caps and cards. Both channels run
// the same script; the half that runs processes is fake.
// The real systemd is in src/executor/background.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { BackgroundJob, BackgroundJobs, BackgroundState, TurnRequest } from '../../src/contracts/index.ts';
import { FOREVER, limitJob, pastJobs, stopJob, WaitStore } from '../../src/session/index.ts';
import { drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';
import type { Call } from '../support/fake-forge.ts';

after(removeDirs);

/** Records what was started and stopped; the test changes how each one is doing. */
class FakeJobs implements BackgroundJobs {
  readonly started: BackgroundJob[] = [];
  readonly stopped: string[] = [];
  readonly states = new Map<string, BackgroundState>();
  /** Which ports have a program listening. */
  readonly ports = new Set<number>();
  registered: ((key: string) => boolean) | undefined;
  broken = '';
  /** How long a start takes. */
  slow = 0;
  async start(job: BackgroundJob) {
    if (this.slow) await new Promise((r) => setTimeout(r, this.slow));
    if (this.broken) throw new Error(this.broken);
    this.started.push(job);
    this.states.set(job.key, { state: 'running' });
    const port = Number(/serve (\d+)/.exec(job.command)?.[1]);
    if (port) this.ports.add(port);
  }
  async look(key: string): Promise<BackgroundState> {
    if (this.broken) throw new Error(this.broken);
    return this.states.get(key) ?? { state: 'gone' };
  }
  limits: [key: string, until: number][] = [];
  async limit(key: string, until: number) {
    this.limits.push([key, until]);
  }
  async stop(key: string) {
    this.stopped.push(key);
    this.states.set(key, { state: 'ended', how: 'signal', code: 'TERM' });
    this.ports.clear();
  }
  log = (key: string) => ({ tail: '最后一行', file: `/logs/${key}` });
  address = async (port: number) =>
    this.ports.has(port) ? { url: `http://192.168.1.5:${port}`, inside: true } : undefined;
  async tidy(registered: (key: string) => boolean) {
    this.registered = registered;
  }
  key = (name = 0) => this.started.at(name)?.key ?? '';
  end = (key: string, code: string) => this.states.set(key, { state: 'ended', how: 'exit', code });
}

const HOUR = 3600_000;
const quiet = () => new Promise((r) => setTimeout(r, 400));
const TOOLS = ['run_background', 'check_background', 'stop_background'];
const command = (name: string, more: Call = {}): Call => ({
  ...{ what: 'command', name, command: 'make', next: '写结论' },
  ...more,
});
const service = (name: string, port: number, more: Call = {}): Call => ({
  ...{ what: 'service', name, command: `serve ${port}`, port },
  ...more,
});

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-102, background jobs: ${name}`, { timeout: 60_000, concurrency: true }, () => {
      type Play = (call: (tool: string, c: Call) => Promise<string>, r: TurnRequest) => Promise<string>;
      const scene = async (f: (t: Awaited<ReturnType<typeof open>>) => Promise<void>) => {
        const t = await open();
        try {
          await f(t);
        } finally {
          t.sessions.stop();
          t.d.close();
        }
      };
      const open = async () => {
        const jobs = new FakeJobs();
        const t = await setup(make, { background: jobs });
        const { d, executor, sessions, db } = t;
        await sessions.recover();
        const ran = async (n: number) => {
          await until(`${n} turns finished`, () => !!executor.turns[n - 1]?.end);
          await sessions.idle();
        };
        /** Says something; the turn calls tools as play tells it; returns what the tools said. */
        const ask = async (thread: string, play?: Play, user = 'pm-bob') => {
          let heard = '';
          executor.play = async (r) => {
            const call = (tool: string, c: Call) => {
              const found = r.tools?.find((x) => x.name === tool);
              assert.ok(found, `was given ${tool}`);
              return found.call(c).catch((e: Error) => `错误：${e.message}`);
            };
            heard = (await play?.(call, r)) ?? '';
            return '好了';
          };
          const n = executor.turns.length;
          await d.say(thread, user, '做一件事', true);
          await ran(n + 1);
          executor.play = async () => '接着做完了';
          return heard;
        };
        const said = (thread: string) => d.brainTexts(thread).join('\n');
        const waiting = () => db.prepare(`SELECT * FROM waits WHERE status = 'waiting'`).all();
        return { ...t, jobs, ran, ask, said, waiting };
      };

      it('after the command ends, the same task carries on once for the original requester, with the exit code, the log and the next step; a failed lookup does not count as ended', () =>
        scene(async ({ jobs, executor, ask, ran, said, waiting }) => {
          jobs.slow = 300;
          const told = await ask('w', (call) => call('run_background', command('全量测试')));
          assert.match(told, /Started: 后台命令「全量测试」/);
          assert.equal(jobs.started[0]?.dir, `/work/${executor.turns[0]?.sessionKey}`);
          assert.equal(jobs.started[0]?.serve, false);
          await until('written on the card', () => said('w').includes('等待中：后台命令「全量测试」'));
          jobs.broken = '连不上 systemd';
          await quiet();
          assert.equal(executor.turns.length, 1, 'unknown does not mean ended');
          jobs.broken = '';
          jobs.end(jobs.key(), '7');
          await ran(2);
          const turn = executor.turns[1];
          assert.equal(turn?.commander.name, 'pm-bob');
          assert.match(turn?.prompt ?? '', /后台命令「全量测试」异常结束（退出码 7）/);
          assert.match(
            turn?.prompt ?? '',
            /The next step you wrote down: 写结论[\s\S]*最后一行[\s\S]*The original command:\n做一件事/,
          );
          await quiet();
          assert.equal(executor.turns.length, 2, 'wakes the agent only once');
          assert.equal(waiting().length, 0);
        }));

      it('a command that ends right away is reported to the agent on the spot, one that cannot start gets a reason, and neither wakes it later', () =>
        scene(async ({ jobs, executor, ask, waiting }) => {
          const start = jobs.start.bind(jobs);
          jobs.start = async (job) => {
            await start(job);
            jobs.end(job.key, '127');
          };
          const told = await ask('w', (call) => call('run_background', command('写错了')));
          assert.match(told, /异常结束（退出码 127）[\s\S]*最后一行/);
          jobs.start = () => Promise.reject(new Error('no such directory'));
          assert.match(
            await ask('w', (call) => call('run_background', command('起不来'))),
            /Could not start it: no such directory/,
          );
          await quiet();
          assert.equal(executor.turns.length, 2);
          assert.equal(waiting().length, 0);
        }));

      it('once a service is ready, its URL is on the card and the task finishes as usual; it moves to the new card when the requester speaks again, not when others do; Stop stops it without waking the agent', () =>
        scene(async ({ d, db, jobs, executor, ask, said, waiting }) => {
          const told = await ask('w', (call) => call('run_background', service('预览', 4000)));
          assert.match(told, /Ready: .*http:\/\/192\.168\.1\.5:4000.*Colleagues on the internal network can open it/);
          await until('written on the card', () =>
            said('w').includes('正在运行后台服务「预览」（http://192.168.1.5:4000）'),
          );
          assert.doesNotMatch(said('w'), /等待中/);
          const at = () => Number((waiting()[0] as { turn_id: number }).turn_id);
          const first = at();
          await ask('w', undefined, 'qa-amy');
          await quiet();
          assert.equal(at(), first, "carrying on later uses the requester's permissions");
          await ask('w');
          await until('moves to the new card', () => at() > first);
          assert.match(await d.click('w', 'qa-amy', 'unserve'), /正在停止/);
          await until('stopped', () => jobs.stopped.includes(jobs.key()));
          await until('says who', () => said('w').includes('由 qa-amy 停止后台服务「预览」'));
          await quiet();
          assert.equal(executor.turns.length, 3);
          assert.equal(db.prepare('SELECT status FROM waits').get()?.status, 'cancelled');
        }));

      it('stopped by an admin in the console: the agent is not woken, the service is not started again, and the card in the thread says it was an admin; a new expiry changes the card without restarting the process', () =>
        scene(async ({ d, db, jobs, executor, ask, said, waiting }) => {
          await ask('w', (call) => call('run_background', service('预览', 4030)));
          await ask('x', (call) => call('run_background', command('导入')));
          // The admin console is another process that shares only the database and systemd with the service.
          const waits = new WaitStore(db);
          const [served] = pastJobs(waits).filter((j) => j.kind === 'serve');
          assert.ok(served && (await limitJob(waits, jobs, served, FOREVER)));
          assert.deepEqual(jobs.limits, [[jobs.key(), FOREVER]]);
          await until('the card changes with it', () =>
            said('w').includes('正在运行后台服务「预览」（http://192.168.1.5:4030），长期运行'),
          );
          for (const j of pastJobs(waits)) assert.ok(await stopJob(waits, jobs, j));
          await until('written on the card', () => said('w').includes('由管理员停止后台服务「预览」'));
          await until('written on the card', () => said('x').includes('由管理员停止后台命令「导入」'));
          await quiet();
          assert.equal(said('w').split('由管理员停止').length, 2, 'written only once');
          assert.doesNotMatch(d.brainTexts('x').at(-1) ?? '', /等待中/);
          assert.equal(executor.turns.length, 2);
          assert.equal(jobs.started.length, 2);
          assert.equal(waiting().length, 0);
          assert.equal(await limitJob(waits, jobs, served, FOREVER), false, 'what has ended is not changed again');
          assert.equal(jobs.limits.length, 1);
        }));

      it('the agent is woken after a service keeps failing, and an indefinite one stays indefinite when started again after a fix; for a task someone stopped, it is only written on the card', () =>
        scene(async ({ d, jobs, executor, ask, ran, said }) => {
          const told = await ask('w', (call) => call('run_background', service('预览', 4001, { hours: 0 })));
          assert.match(told, /Ready: .*，长期运行/);
          executor.play = async (r) => {
            const run = r.tools?.find((x) => x.name === 'run_background');
            for (const hours of [undefined, 5]) await run?.call(service('预览', 4001, hours ? { hours } : {}));
            await run?.call(command('导入', { hours: 0 }));
            return '修好了';
          };
          jobs.ports.clear();
          jobs.end(jobs.key(), '1');
          await ran(2);
          const ends = jobs.started.map((j) =>
            j.until === FOREVER ? '长期' : Math.round((j.until - Date.now()) / HOUR),
          );
          assert.deepEqual(
            ends,
            ['长期', '长期', 5, 12],
            'left unsaid means unchanged, and what is said applies; a long command cannot run indefinitely',
          );
          assert.match(executor.turns[1]?.prompt ?? '', /后台服务「预览」已停止运行（退出码 1）/);

          await ask('x', (call) => call('run_background', service('接口', 4002)));
          executor.play = undefined;
          await d.say('x', 'pm-bob', '接着改 sleep=20000', true);
          await until('running', () => executor.turns.length === 4);
          await until('there is a card', () => said('x').includes('正在处理'));
          await d.click('x', 'pm-bob', 'stop');
          await ran(4);
          jobs.end(jobs.key(4), '1');
          await until('written on the card', () => said('x').includes('后台服务「接口」已停止运行（退出码 1）'));
          await quiet();
          assert.equal(executor.turns.length, 4);
        }));

      it('after the machine restarts, services start again as they were; commands do not run again, and the agent is woken to decide', () =>
        scene(async (t) => {
          const { jobs, executor, ask } = t;
          await ask('w', async (call) => {
            await call('run_background', service('预览', 4003));
            return call('run_background', command('导入'));
          });
          t.sessions.stop();
          jobs.states.clear();
          const again = t.restart();
          try {
            await again.recover();
            await until('woken', () => executor.turns.length === 2);
            assert.match(executor.turns[1]?.prompt ?? '', /后台命令「导入」因机器重启或异常中断，没有自动重新运行/);
            assert.ok(jobs.registered?.(jobs.key(0)), 'registered ones are not cleaned up');
            assert.ok(!jobs.registered?.('lost'));
            assert.equal(jobs.started.length, 3);
            assert.deepEqual(jobs.started[2], jobs.started[0]);
          } finally {
            again.stop();
          }
        }));

      it('stopped at the time limit, and the agent is woken; "Stop and cancel" stops the commands too, even one that is still starting', () =>
        scene(async ({ d, jobs, executor, ask, ran, said, waiting }) => {
          await ask('w', (call) => call('run_background', command('很久', { hours: 0.0008 })));
          await ran(2);
          assert.match(executor.turns[1]?.prompt ?? '', /「很久」已到最长运行时间，已停止/);
          assert.deepEqual(jobs.stopped, [jobs.key()]);
          await ask('x', (call) => call('run_background', command('不要了')));
          await d.click('x', 'pm-bob', 'unwait');
          await until('stopped', () => jobs.stopped.includes(jobs.key(1)));
          await quiet();
          assert.equal(executor.turns.length, 3);
          assert.equal(waiting().length, 0);

          // Stopped before the start finished: once started it must be stopped too, leaving nothing unregistered.
          const start = jobs.start.bind(jobs);
          let told: Promise<string> | undefined;
          await ask('y', async (call) => {
            await until('there is a card', () => said('y').includes('正在处理'));
            const stopped = Promise.withResolvers<void>();
            jobs.start = (job) => stopped.promise.then(() => start(job));
            told = call('run_background', command('半路'));
            await until('registered', () => waiting().length === 1);
            await d.click('y', 'pm-bob', 'stop');
            await until('no longer registered', () => waiting().length === 0);
            stopped.resolve();
            return told;
          });
          assert.match((await told) ?? '', /Could not start it: someone stopped it while it was starting/);
          assert.equal(jobs.states.get(jobs.key(2))?.state, 'ended');
        }));

      it('at most 3 in a thread; the same name stops the old one first; a port in use or missing parameters prevent a start; they can be viewed and stopped', () =>
        scene(async ({ jobs, ask, waiting }) => {
          await ask('w', async (call) => {
            jobs.ports.add(80);
            assert.match(await call('run_background', service('占用', 80)), /Port 80 is used by another program/);
            assert.match(await call('run_background', command('没写', { next: '' })), /next is missing/);
            assert.match(await call('run_background', command('长'.repeat(61))), /name must be a single line/);
            assert.match(await call('run_background', command('')), /name must be a single line/);
            assert.match(await call('run_background', service('没写', 0)), /port is missing/);
            assert.equal(jobs.started.length, 0);
            for (const [i, n] of ['甲', '乙', '丙'].entries()) await call('run_background', service(n, 4010 + i));
            assert.match(await call('run_background', command('丁')), /At most 3 background jobs.*甲, 乙, 丙/);
            const old = jobs.key(2);
            await call('run_background', service('丙', 4020));
            assert.ok(jobs.stopped.includes(old));
            assert.equal(waiting().length, 3);
            assert.match(await call('check_background', {}), /甲[\s\S]*乙[\s\S]*丙.*4020/);
            assert.match(await call('check_background', { name: '甲' }), /Running: [\s\S]*最后一行/);
            assert.match(await call('stop_background', { name: '甲' }), /Stopped "甲"/);
            assert.match(
              await call('stop_background', { name: '甲' }),
              /no background job with this name\. Running: 乙, 丙/,
            );
            jobs.end(jobs.key(1), '0');
            assert.match(await call('check_background', { name: '乙' }), /已停止运行（退出码 0）/);
            return '';
          });
          assert.equal(waiting().length, 1, 'a result already read is not registered again');
        }));

      it('sandboxed bots and machines that cannot run them do not get these tools', () =>
        scene(async (t) => {
          t.executor.background = undefined;
          await t.ask('w');
          const names = t.executor.turns[0]?.tools?.map((x) => x.name) ?? [];
          assert.ok(names.includes('wait'));
          assert.ok(!names.some((n) => TOOLS.includes(n)));
        }));
    });
  }
});
