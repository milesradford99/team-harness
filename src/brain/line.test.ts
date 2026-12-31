// D-77: when the exit is checked, what counts as a change, and when admins are told. Requests really leaving through
// the line and notices reaching admins are in the scenario test line.test.ts.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { LineSettings, OwnSettings } from '../config/index.ts';
import { guardOf, lineOf, lineReports, type OnCheck, readLineNow } from './line.ts';

const MINUTE = 60_000;
const settings = { channel: 'terminal' } as unknown as OwnSettings;
const PLAIN = {
  ...{ proxy: 'http://127.0.0.1:1', check: 'http://trace.test/' },
  exit: { ip: '203.0.113.1', region: 'US' },
} as LineSettings;
const WITH_ISP: LineSettings = { ...PLAIN, isp: { host: 'isp.test', port: 1080 } };

describe('checking the exit of the line', () => {
  let now = { ip: '', region: '' };
  let looks = 0;
  let down = false;
  let blocked = false;
  const guard = (line: LineSettings, onCheck?: OnCheck) =>
    guardOf(
      settings,
      line,
      async () => {
        looks++;
        if (down) throw new Error('disconnected');
        return new Response(blocked ? 'no' : `ip=${now.ip}\nloc=${now.region}\n`);
      },
      onCheck,
    );
  /** What was told, in one word each time. */
  const heard = () => {
    const words: string[] = [];
    const onCheck: OnCheck = (r) =>
      void words.push(r.down ? 'down' : r.stopped ? 'stopped' : r.problem ? 'maybe' : r.unsure ? 'unsure' : 'ok');
    return { words, onCheck };
  };
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += 1000) {
      mock.timers.tick(1000);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
  };

  beforeEach(() => {
    [now, looks, down, blocked] = [{ ip: '203.0.113.1', region: 'US' }, 0, false, false];
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  });
  afterEach(() => mock.timers.reset());

  it('does not ask while idle; sends right away after a recent check; after 10 minutes, checks before the next request', async () => {
    const g = guard(PLAIN);
    await g.ready();
    assert.equal(looks, 1);
    mock.timers.tick(9 * MINUTE);
    await g.ready();
    assert.equal(looks, 1, 'just checked');
    mock.timers.tick(60 * MINUTE);
    assert.equal(looks, 1, 'no requests, so no check');
    await g.ready();
    assert.equal(looks, 2);
    g.stop();
  });

  it('INV-16: without an ISP set, only the region matters: a new node keeps working, a new region stops the line; with an ISP set, the IP must match too', async () => {
    now = { ip: '198.51.100.77', region: 'US' };
    const plain = guard(PLAIN);
    await plain.ready();
    plain.stop();
    const isp = guard(WITH_ISP);
    await assert.rejects(isp.ready(), /出口变为 198\.51\.100\.77（US），与确认过的 203\.0\.113\.1（US）不一致，已停用/);
    isp.stop();
    now = { ip: '203.0.113.1', region: 'JP' };
    const moved = guard(PLAIN);
    await assert.rejects(moved.ready(), /出口变为 203\.0\.113\.1（JP）/);
    moved.stop();
  });

  it('INV-16: nothing is sent until a check has succeeded once; after that, a failed lookup keeps things as they are', async () => {
    down = true;
    const never = guard(PLAIN);
    await assert.rejects(never.ready(), /无法查询出口/);
    never.stop();
    down = false;
    const once = guard(PLAIN);
    await once.ready();
    down = true;
    mock.timers.tick(11 * MINUTE);
    await once.ready();
    once.stop();
  });

  it('a passing failure is not "disconnected", however many requests fail meanwhile; one that lasts is', async () => {
    const { words, onCheck } = heard();
    const g = guard(PLAIN, onCheck);
    await g.ready();
    await pass(MINUTE);
    down = true;
    for (let i = 0; i < 60; i++) {
      g.failed();
      await pass(1000);
    }
    assert.ok(words.includes('maybe') && !words.includes('down'), words.join());
    assert.ok(looks <= 4, `failing requests do not each cause a lookup: ${looks}`);
    await pass(MINUTE);
    assert.equal(words.at(-1), 'down');
    g.stop();
  });

  it('an answered request shows at once that the line works again, and has the exit looked up once', async () => {
    const { words, onCheck } = heard();
    const g = guard(PLAIN, onCheck);
    await g.ready();
    down = true;
    await pass(MINUTE);
    g.failed();
    await pass(5 * MINUTE);
    assert.equal(words.at(-1), 'down');
    down = false;
    const before = looks;
    g.worked();
    assert.equal(words.at(-1), 'ok');
    await pass(1000);
    for (let i = 0; i < 100; i++) g.worked();
    await pass(5 * MINUTE);
    assert.equal(looks, before + 1);
    g.stop();
  });

  it('INV-16: with the wrong exit, an answered request does not enable the line; only a lookup does', async () => {
    const g = guard(PLAIN);
    await g.ready();
    now = { ip: '203.0.113.1', region: 'JP' };
    mock.timers.tick(11 * MINUTE);
    await assert.rejects(g.ready(), /出口变为/);
    down = true;
    await pass(5 * MINUTE);
    g.worked();
    await assert.rejects(g.ready(), /出口变为/, 'a failed lookup does not change the reason either');
    g.stop();
  });

  it('the website that tells the exit refuses to answer: the line still works; before the first answer, requests stay stopped (INV-16)', async () => {
    const { words, onCheck } = heard();
    const g = guard(PLAIN, onCheck);
    await g.ready();
    blocked = true;
    mock.timers.tick(11 * MINUTE);
    await g.ready();
    await pass(10 * MINUTE);
    assert.deepEqual([...new Set(words)], ['ok', 'unsure']);
    g.stop();
    const never = guard(PLAIN);
    await assert.rejects(never.ready(), /无法查询出口/);
    never.worked();
    await assert.rejects(never.ready(), /无法查询出口/);
    never.stop();
  });

  it('while tasks wait, recovery is noticed within a tenth of how long it was down, at least 30 seconds; a whole day takes few lookups', async () => {
    for (const [minutes, atMost] of [
      [3, 31],
      [60, 6.2 * 60],
    ] as const) {
      const { words, onCheck } = heard();
      const g = guard(PLAIN, onCheck);
      down = false;
      await g.ready();
      down = true;
      await pass(MINUTE);
      g.failed();
      const wait = async (seconds: number) => {
        for (let s = 0; s < seconds && words.at(-1) !== 'ok'; s++) {
          await pass(1000);
          g.wanted();
        }
      };
      await pass(1000);
      await wait(minutes * 60);
      down = false;
      const from = Date.now();
      await wait(3600);
      assert.ok(Date.now() - from <= atMost * 1000, `${minutes} min: ${(Date.now() - from) / 1000} s`);
      g.stop();
    }
    down = false;
    const g = guard(PLAIN);
    await g.ready();
    looks = 0;
    down = true;
    for (let s = 0; s < 24 * 3600; s += 15) {
      if (!s) g.failed();
      g.wanted();
      mock.timers.tick(15_000);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    // One every 10 minutes would be 144.
    assert.ok(looks <= 175, `${looks}`);
    g.stop();
  });
});

it('without an ISP it goes through the VPN only; with one it includes the password, and says what is missing when a password is needed but absent', () => {
  const { proxy } = PLAIN;
  assert.deepEqual(lineOf(PLAIN, 'pw'), { proxy });
  assert.deepEqual(lineOf(WITH_ISP, undefined), { proxy, isp: { host: 'isp.test', port: 1080 } });
  const isp = { host: 'isp.test', port: 1080, user: 'u' };
  assert.deepEqual(lineOf({ ...PLAIN, isp }, 'pw'), { proxy, isp: { ...isp, password: 'pw' } });
  assert.throws(() => lineOf({ ...PLAIN, isp }, undefined), /缺少网络线路的 ISP 密码/);
});

it('admins get one private message each for stopped, disconnected and recovered; both sides count together, and recovery means both are back; reports from a replaced generation do not count', () => {
  const db = new DatabaseSync(':memory:');
  const [told, why]: [string[], string[]] = [[], []];
  const reports = lineReports(db, (a) => {
    told.push(a.title);
    why.push(a.line);
  });
  const fine = { exit: PLAIN.exit, stopped: false, down: false };
  const down = { ...fine, down: true, problem: 'VPN 代理没有响应' };
  const one = reports.next();
  one.use();
  const [box, direct] = [one.check('sandboxed'), one.check('direct')];
  box(fine);
  assert.deepEqual(told, [], 'it was fine all along, so there is nothing to say');
  box({ ...fine, problem: '查不到出口' });
  assert.deepEqual(told, [], 'one that failed just now means nothing yet');
  assert.equal(readLineNow(db)?.problem, undefined, 'nor do the pages show it');
  let wanted = 0;
  one.wake('sandboxed', () => wanted++);
  assert.equal(one.up('sandboxed'), false);
  assert.equal(wanted, 1, 'a waiting task has it looked at again');
  box(down);
  box(down);
  direct(fine);
  assert.deepEqual(told, ['网络线路连接失败，任务可能无法执行']);
  assert.match(why[0] ?? '', /^VPN 代理没有响应。恢复后，期间中断的任务自动继续/);
  assert.deepEqual([one.up('sandboxed'), one.up('direct')], [false, true], 'tasks on the other side do not wait');
  assert.equal(readLineNow(db)?.problem, 'VPN 代理没有响应');
  box({ ...fine, problem: '查不到出口' });
  assert.equal(told.length, 1, 'one side still cannot be looked up, so it has not recovered');
  box(fine);
  box({ ...down, stopped: true });
  assert.deepEqual(told.slice(1), ['网络线路已恢复', '网络线路异常，已停用模型请求']);
  assert.match(why[1] ?? '', /^出口 203\.0\.113\.1（US）。新任务可以正常执行/);
  const two = reports.next();
  two.use();
  box(fine);
  assert.equal(told.length, 3, 'a replaced generation saying it is fine does not count');
  assert.equal(readLineNow(db), undefined);
});

it('with several bots, a line alert names only the side and bots affected, and so does the recovery', () => {
  const db = new DatabaseSync(':memory:');
  const alarms: { title: string; lines?: string[] }[] = [];
  const reports = lineReports(db, (a) => alarms.push({ title: a.title, ...(a.lines ? { lines: a.lines } : {}) }));
  const fine = { exit: PLAIN.exit, stopped: false, down: false };
  const down = { ...fine, down: true, problem: 'VPN 代理没有响应' };
  const gen = reports.next();
  gen.use();
  const box = gen.check('sandboxed', ['沙箱机器人A', '沙箱机器人B']);
  const dir = gen.check('direct', ['直连机器人C']);
  box(fine);
  dir(fine);
  assert.equal(alarms.length, 0);
  // Only the sandboxed side is down and the direct side is fine: name only the bots on the sandboxed side.
  box(down);
  assert.equal(alarms.length, 1);
  assert.match(alarms[0]?.lines?.[0] ?? '', /沙箱模式（沙箱机器人A、沙箱机器人B）/);
  assert.doesNotMatch(alarms[0]?.lines?.join('\n') ?? '', /直连机器人C/);
  // The sandboxed side is back: report recovery for the sandboxed side.
  box(fine);
  assert.equal(alarms.length, 2);
  assert.equal(alarms[1]?.title, '网络线路已恢复');
  assert.match(alarms[1]?.lines?.[0] ?? '', /沙箱模式（沙箱机器人A、沙箱机器人B）/);
});
