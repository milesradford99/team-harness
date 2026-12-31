// Contract tests for retrying by itself (D-70, D-104): work that failed because the network line or the model service
// was interrupted, or because a plan's quota ran out, carries on after recovery, with the same person and card and the
// permissions of that moment (INV-14); it can be stopped, survives a restart and has a limit. Both channels run the
// same script with a fake executor; the real line and model are in the scenario tests line.test.ts and alarms.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Outage } from '../../src/session/index.ts';
import { APPROVER, type Driver, drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

const said = (d: Driver, thread: string) => d.brainTexts(thread).join('\n');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LINE = '网络线路不通：VPN 代理没有响应';
const SERVICE = '模型服务无响应，请稍后重试';
const SPENT = 'Claude 账号的 5 小时额度已用完';
const HOUR = 3600_000;

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-70, retrying after an interruption: ${name}`, { timeout: 60_000, concurrency: true }, () => {
      type Scene = Awaited<ReturnType<typeof setup>> & { net: { up: boolean } };
      const scene = async (f: (t: Scene) => Promise<void>, retryAfterMs = [50, 50]) => {
        const net = { up: true };
        const kinds: Record<string, Outage> = { [LINE]: 'line', [SERVICE]: 'service' };
        const t = await setup(make, { outages: { kindOf: (x) => kinds[x], up: () => net.up }, retryAfterMs });
        try {
          await t.sessions.recover();
          await f({ ...t, net });
        } finally {
          t.sessions.stop();
          t.d.close();
        }
      };

      it('INV-14: with the line down it waits without trying again and again; once back, it carries on for the same person on the same card, without one-time approvals', () =>
        scene(async ({ d, executor, sessions, net, wantsWrite }) => {
          await d.say('a', 'pm-bob', '修翻页 sleep=400', true);
          await until('started', () => executor.turns.length === 1);
          wantsWrite(0);
          await sessions.idle();
          net.up = false;
          executor.broken = LINE;
          // The turn that runs again after approval hits an interruption.
          await d.click({ dm: APPROVER }, APPROVER, 'once');
          await until('says it waits for recovery', () => said(d, 'a').includes(`${LINE}，恢复后自动继续`));
          await pause(400);
          assert.equal(executor.turns.length, 2, 'no retry while the line is still down');
          assert.equal(sessions.resumed(), '中断的任务将自动继续：pm-bob 1 个。');
          executor.broken = '';
          net.up = true;
          await until('carries on by itself', () => executor.turns.length === 3);
          const turn = executor.turns[2];
          assert.equal(turn?.commander.name, 'pm-bob');
          assert.match(
            turn?.prompt ?? '',
            /First check how far it got[\s\S]*The interrupted command:\n修翻页 sleep=400/,
          );
          assert.match(wantsWrite(2), /已提交申请/, 'an earlier "just once" approval does not count');
          await sessions.idle();
          assert.match(said(d, 'a'), /网络线路中断过，已自动继续/);
          assert.match(said(d, 'a'), /答复 pm-bob：第 3 轮/);
          if ('mock' in d) assert.equal(d.brainTexts('a').length, 1, 'only one card');
          assert.equal(sessions.resumed(), '');
        }));

      it('the model service keeps not responding: stops at the limit, says how many times it tried and waits for "Retry", which starts the count again', () =>
        scene(async ({ d, executor, sessions }) => {
          executor.broken = SERVICE;
          await d.say('b', 'pm-bob', '看一下', true);
          await until('came to a stop', () => said(d, 'b').includes('已自动重试 2 次，仍未成功：模型服务无响应'));
          await pause(300);
          assert.equal(executor.turns.length, 3);
          assert.equal(sessions.resumed(), '以下任务需要发起人点击“重试”：pm-bob 1 个。');
          executor.broken = '';
          await d.click('b', 'pm-bob', 'retry');
          await until('all done', () => said(d, 'b').includes('答复 pm-bob：第 4 轮'));
        }));

      it('can be stopped while waiting, and then does not run after recovery', () =>
        scene(async ({ d, executor, net }) => {
          net.up = false;
          executor.broken = LINE;
          await d.say('c', 'pm-bob', '看一下', true);
          await until('waiting', () => said(d, 'c').includes('恢复后自动继续'));
          executor.broken = '';
          assert.equal(await d.click('c', 'qa-amy', 'stop'), '已取消');
          net.up = true;
          await pause(300);
          assert.equal(executor.turns.length, 1);
          assert.match(said(d, 'c'), /已停止/);
        }));

      it('other commands in the thread do not wait for it', () =>
        scene(async ({ d, executor, net }) => {
          net.up = false;
          executor.broken = LINE;
          await d.say('o', 'pm-bob', '看一下', true);
          await until('waiting', () => said(d, 'o').includes('恢复后自动继续'));
          executor.broken = '';
          await d.say('o', 'qa-amy', '另一件', true);
          await until('does something else first', () => said(d, 'o').includes('答复 qa-amy：第 2 轮'));
          net.up = true;
          await until('then carries on', () => said(d, 'o').includes('答复 pm-bob：第 3 轮'));
        }));

      it('keeps waiting after a service restart; failures for other reasons are not retried', () =>
        scene(async ({ d, executor, sessions, net, restart }) => {
          net.up = false;
          executor.broken = LINE;
          await d.say('e', 'pm-bob', '看一下', true);
          await until('waiting', () => said(d, 'e').includes('恢复后自动继续'));
          sessions.stop();
          await sessions.idle();
          executor.broken = '任务执行失败';
          const again = restart();
          await again.recover();
          await pause(200);
          assert.equal(executor.turns.length, 1);
          net.up = true;
          await until('carried on', () => executor.turns.length === 2);
          await again.idle();
          await pause(300);
          assert.equal(executor.turns.length, 2, 'this one is not a passing fault');
          again.stop();
        }));

      it('INV-14: when the quota runs out, says when it resets and carries on then, for the same person on the same card; no attempt before the reset, and a restart does not lose it', () =>
        scene(async ({ d, executor, sessions, restart, wantsWrite }) => {
          await d.say('p', 'pm-bob', '修翻页 sleep=400', true);
          await until('started', () => executor.turns.length === 1);
          wantsWrite(0);
          await sessions.idle();
          // Approving, saying so and restarting must all fit before the reset; on a busy machine 1.5 seconds is not
          // enough.
          Object.assign(executor, { broken: SPENT, resetsAt: Date.now() + 4000 });
          // The turn that runs again after approval used up the quota.
          await d.click({ dm: APPROVER }, APPROVER, 'once');
          await until('says when it resets', () => /已用完，(\d\d-\d\d )?\d\d:\d\d 恢复后自动继续/.test(said(d, 'p')));
          sessions.stop();
          await sessions.idle();
          const again = restart();
          await again.recover();
          assert.equal(again.resumed(), '中断的任务将自动继续：pm-bob 1 个。');
          assert.equal(executor.turns.length, 2, 'no attempt before the reset');
          executor.broken = '';
          await until('carries on by itself', () => executor.turns.length === 3);
          assert.ok(Date.now() >= (executor.resetsAt ?? 0), 'tried only after the reset');
          assert.equal(executor.turns[2]?.commander.name, 'pm-bob');
          assert.match(wantsWrite(2), /已提交申请/, 'an earlier "just once" approval does not count');
          await again.idle();
          assert.match(said(d, 'p'), /账号额度用完过，恢复后已自动继续/);
          if ('mock' in d) assert.equal(d.brainTexts('p').length, 1, 'only one card');
          again.stop();
        }));

      it('a quota that resets more than a day later: does not carry on by itself, says when it resets and offers "Retry"; one that keeps running out stops at the limit; it can be stopped while waiting', () =>
        scene(async ({ d, executor }) => {
          Object.assign(executor, { broken: SPENT, resetsAt: Date.now() + 25 * HOUR });
          await d.say('q', 'pm-bob', '看一下', true);
          await until('says when it resets', () => /额度已用完，\d\d-\d\d \d\d:\d\d 恢复/.test(said(d, 'q')));
          await pause(300);
          assert.equal(executor.turns.length, 1);
          assert.doesNotMatch(said(d, 'q'), /自动继续/);

          executor.resetsAt = Date.now();
          await d.click('q', 'pm-bob', 'retry');
          await until('came to a stop', () => said(d, 'q').includes(`已自动重试 2 次，仍未成功：${SPENT}`));
          assert.equal(executor.turns.length, 4);

          executor.resetsAt = Date.now() + HOUR;
          await d.say('r', 'pm-bob', '看一下', true);
          await until('waiting', () => said(d, 'r').includes('恢复后自动继续'));
          assert.equal(await d.click('r', 'qa-amy', 'stop'), '已取消');
          assert.match(said(d, 'r'), /已停止/);
        }));

      it('a task handed out by the front desk: not reported as failed while waiting, and its result is reported only once', () =>
        scene(async ({ d, executor, net }) => {
          executor.play = async (r) => {
            if (!r.readTools) return '翻页修好了';
            if (!r.prompt.includes('<message')) return 'NO_REPLY';
            await r.tools?.find((x) => x.name === 'start_task')?.call({ title: '修翻页' });
            net.up = false;
            executor.broken = LINE;
            return '开始修了';
          };
          // The front desk's own turn is past the point of failure; what fails is the task it handed out.
          await d.say('chat', 'pm-bob', '修一下翻页', true);
          await until('the task is waiting', () => said(d, 'task1').includes('恢复后自动继续'));
          await pause(200);
          assert.doesNotMatch(said(d, 'chat'), /网络线路不通|未完成/);
          executor.broken = '';
          net.up = true;
          await until('reported the result', () => said(d, 'chat').includes('翻页修好了'));
          assert.doesNotMatch(said(d, 'chat'), /网络线路不通|未完成/);
        }));
    });
  }
});
