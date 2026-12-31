// Contract tests for waiting (D-70): the agent registers what to wait for and ends; with the result it carries on by
// itself, same person and card, with the permissions of that moment (INV-14); it can be stopped and has limits.
// Both channels run the same script; the executor and the code platform are fake. The real lookups are in
// src/gateway/watch.test.ts and the scenario tests.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { TurnRequest } from '../../src/contracts/index.ts';
import { APPROVER, type Driver, drivers, OPEN, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { type Call, FakeWatcher, PR, prOf, review, wait } from '../support/fake-forge.ts';

after(removeDirs);

const said = (d: Driver, thread: string) => d.brainTexts(thread).join('\n');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const checks = { what: 'checks', pr: PR, minutes: 60, next: '没过就接着修' };

for (const [name, make] of drivers) {
  describe(`D-70, waiting: ${name}`, { timeout: 60_000, concurrency: true }, () => {
    /** calls are given by turn: which tools the nth turn calls; answers is what the tools said. */
    const scene = async (
      calls: Call[][],
      f: (
        t: Awaited<ReturnType<typeof setup>> & {
          watcher: FakeWatcher;
          answers: string[];
          ask: (text: string) => Promise<void>;
        },
      ) => Promise<void>,
    ) => {
      const watcher = new FakeWatcher();
      const t = await setup(make, { watcher });
      const answers: string[] = [];
      let n = 0;
      t.executor.act = async (req: TurnRequest) => {
        for (const c of calls[n++] ?? []) answers.push(await wait(req, c));
      };
      const ask = async (text: string) => {
        const before = t.executor.turns.length;
        await t.d.say('w', 'pm-bob', text, true);
        await until('the turn ends', () => !!t.executor.turns[before]?.end);
        await t.sessions.idle();
      };
      try {
        await t.sessions.recover();
        await f({ ...t, watcher, answers, ask });
      } finally {
        t.sessions.stop();
        t.d.close();
      }
    };
    const woken = (t: { executor: { turns: { end?: number }[] } }, n: number) =>
      until(`turn ${n} ends`, () => !!t.executor.turns[n - 1]?.end);

    it('waiting for checks: the card says what it waits for; a failure makes it carry on by itself, same person and card, without one-time approvals (INV-14)', () =>
      scene([[checks]], async (t) => {
        const { d, executor, sessions, watcher, wantsWrite, answers } = t;
        await d.say('w', 'pm-bob', '修翻页 sleep=600', true);
        await until('started', () => executor.turns.length === 1);
        wantsWrite(0);
        await sessions.idle();
        assert.match(answers[0] ?? '', /Registered, waiting for: PR #12 的检查，最晚到/);
        // Approve first: the turn that runs again uses up "just once", and the woken turn must ask again.
        await d.click({ dm: APPROVER }, APPROVER, 'once');
        await woken(t, 2);
        await sessions.idle();
        assert.match(said(d, 'w'), /等待中：PR #12 的检查，最晚到 \d\d-\d\d \d\d:\d\d/);
        assert.match(said(d, 'w'), /取消等待/);
        await pause(300);
        assert.equal(executor.turns.length, 2, 'does not wake without a result');
        watcher.now = { ...watcher.now, checks: 'failed' };
        await until('carries on by itself', () => executor.turns.length === 3);
        const turn = executor.turns[2];
        assert.equal(turn?.commander.name, 'pm-bob');
        assert.match(turn?.prompt ?? '', /PR #12 的检查未通过 \(https:\/\/forge\.test/);
        assert.match(
          turn?.prompt ?? '',
          /The next step you wrote down: 没过就接着修[\s\S]*The original command:\n修翻页 sleep=600/,
        );
        assert.match(wantsWrite(2), /已提交申请/, 'an earlier "just once" approval does not count');
        await sessions.idle();
        assert.match(said(d, 'w'), /PR #12 的检查未通过/);
        if ('mock' in d) assert.equal(d.brainTexts('w').length, 1, 'only one card');
      }));

    it('"Stop waiting" with only background jobs left after the answer: stops waiting for those jobs only, and the registered wait for checks stays', () =>
      scene([[checks]], async (t) => {
        const { d, executor, sessions, watcher } = t;
        await d.say('w', 'pm-bob', '修翻页 bg', true);
        await until('finished answering', () => said(d, 'w').includes('还有 1 个后台任务在运行'));
        assert.match(await d.click('w', 'pm-bob', 'stop'), /已不再等待后台任务/);
        await sessions.idle();
        assert.match(said(d, 'w'), /等待中：PR #12 的检查/);
        watcher.now = { ...watcher.now, checks: 'failed' };
        await until('carries on by itself', () => executor.turns.length === 2);
        assert.match(executor.turns[1]?.prompt ?? '', /PR #12 的检查未通过/);
      }));

    it('checks register one after another: seeing everything pass once does not count, it takes two identical looks in a row', () =>
      scene([[checks]], async (t) => {
        const { watcher, executor, ask } = t;
        const states = ['running', 'passed', 'running', 'running'] as const;
        let i = 0;
        watcher.look = async () => ({ ...OPEN, checks: states[i++] ?? 'running' });
        await ask('修翻页');
        await until('looked several times', () => i > 6);
        assert.equal(executor.turns.length, 1);
      }));

    it('waiting for a review: only new ones count; a merge wakes it too', () =>
      scene([[{ ...checks, what: 'review' }], [{ ...checks, what: 'review' }]], async (t) => {
        const { watcher, executor, ask, sessions } = t;
        watcher.now = { ...OPEN, checks: 'passed', feedback: [review('r1'), review('r2')] };
        await ask('等人看过再改');
        await pause(300);
        assert.equal(executor.turns.length, 1, 'earlier reviews do not count');
        watcher.now = { ...watcher.now, feedback: [review('r1'), review('r2'), review('r3')] };
        await woken(t, 2);
        await sessions.idle();
        assert.match(executor.turns[1]?.prompt ?? '', /PR #12 有新的评审/);
        watcher.now = { ...watcher.now, state: 'merged' };
        await woken(t, 3);
        assert.match(executor.turns[2]?.prompt ?? '', /PR #12 已合并/);
        await sessions.idle();
      }));

    it('anyone can cancel, and the card says who did; a result after that does not wake it', () =>
      scene([[checks]], async (t) => {
        const { d, watcher, executor, ask } = t;
        await ask('修翻页');
        assert.match(await d.click('w', 'qa-amy', 'unwait'), /已取消等待/);
        watcher.now = { ...watcher.now, checks: 'passed' };
        await pause(400);
        assert.equal(executor.turns.length, 1);
        assert.match(said(d, 'w'), /由 qa-amy 取消等待/);
      }));

    it('a new command while waiting runs first and the wait stays; a service restart does not lose it', () =>
      scene([[checks]], async (t) => {
        const { d, watcher, executor, sessions, ask, restart } = t;
        await ask('修翻页');
        await d.say('w', 'qa-amy', '另一个问题', true);
        await woken(t, 2);
        await sessions.idle();
        sessions.stop();
        const again = restart();
        await again.recover();
        watcher.now = { ...watcher.now, checks: 'passed' };
        await woken(t, 3);
        await again.idle();
        again.stop();
        assert.deepEqual(
          executor.turns.map((x) => x.commander.name),
          ['pm-bob', 'qa-amy', 'pm-bob'],
        );
        assert.match(executor.turns[2]?.prompt ?? '', /检查全部通过/);
      }));

    it('at the latest time it wakes once too, and says why nothing came', () =>
      scene([[checks]], async (t) => {
        const { db, watcher, executor, ask } = t;
        await ask('修翻页');
        watcher.broken = 'forge 返回 502';
        db.exec(`UPDATE waits SET until = '2020-01-01T00:00:00.000Z'`);
        await woken(t, 2);
        assert.match(executor.turns[1]?.prompt ?? '', /已到最晚时间，PR #12 没有等到结果（未能查看：forge 返回 502）/);
      }));

    it('no wait when the result is already there; a repository the group cannot read cannot be waited for, and the wait stops when access is withdrawn (INV-04)', () =>
      scene([[checks, { ...checks, pr: prOf('acme/secret') }], [checks]], async (t) => {
        const { d, db, watcher, executor, answers, ask, sessions } = t;
        watcher.now = { ...watcher.now, checks: 'failed' };
        await ask('修翻页');
        assert.match(answers[0] ?? '', /No need to wait, there is already a result: PR #12 的检查未通过/);
        assert.match(answers[1] ?? '', /Only pull requests in GitHub repositories this group can read/);
        watcher.now = { ...watcher.now, checks: 'running' };
        await ask('再来一次');
        t.grants.register('forge', [], []);
        const looks = watcher.looks;
        await until('stopped', () => said(d, 'w').includes('已停止等待'));
        await sessions.idle();
        watcher.now = { ...watcher.now, checks: 'failed' };
        await pause(300);
        assert.equal(executor.turns.length, 2);
        assert.ok(watcher.looks - looks <= 1, 'not looked up any more after access is withdrawn');
        assert.equal(db.prepare(`SELECT status FROM waits`).get()?.status, 'dropped');
      }));

    it('"all passed" right after a push does not count: later checks may not be registered yet', () =>
      scene([[checks]], async (t) => {
        const { watcher, executor, answers, ask } = t;
        watcher.now = { ...watcher.now, checks: 'passed' };
        const asked = ask('修翻页');
        await until('registered', () => answers.length === 1);
        watcher.now = { ...watcher.now, checks: 'failed' };
        await asked;
        assert.match(answers[0] ?? '', /Registered/);
        await woken(t, 2);
        assert.match(executor.turns[1]?.prompt ?? '', /检查未通过/);
      }));

    it('a thread waits for at most 3 things at once; waiting for the same thing again replaces the old one', () =>
      scene([[checks, checks, ...[1, 2, 3].map((m) => ({ what: 'time', minutes: m, next: 'x' }))]], async (t) => {
        await t.ask('修翻页');
        assert.match(t.answers[1] ?? '', /Registered/);
        assert.match(t.answers[3] ?? '', /Registered/);
        assert.match(t.answers[4] ?? '', /at most 3 things at once/);
        assert.match(said(t.d, 'w'), /等待中（3 件）/);
      }));

    it('stops after carrying on 20 times in a row; the count starts again only when the requester clicks "Continue"', () =>
      scene([[], [checks], [checks]], async (t) => {
        const { d, db, answers, ask, executor, sessions } = t;
        await ask('第一件事');
        const row = db.prepare('SELECT * FROM turns').get() as Record<string, string>;
        // Pretend it has carried on 20 times already.
        const add = db.prepare(
          `INSERT INTO turns (thread_key, message_id, thread_json, commander_json, prompt, status, reply_id) VALUES (?, ?, ?, ?, 'x', 'done', 1)`,
        );
        executor.act = undefined;
        const wakes = () => {
          for (let i = 0; i < 20; i++)
            add.run(
              ...(['thread_key', 'thread_json', 'commander_json'] as const).flatMap((k, j) =>
                j === 0 ? [row[k] as string, `wake:x${Math.random()}`] : [row[k] as string],
              ),
            );
        };
        await ask('修翻页 sleep=300');
        wakes();
        const last = executor.turns.at(-1);
        answers.push(await wait(last, checks));
        assert.match(answers.at(-1) ?? '', /20 times in a row, so it cannot wait again/);
        await until('written on the card', () => said(d, 'w').includes('等待发起人确认'));
        assert.match(await d.click('w', 'qa-amy', 'retry'), /仅 pm-bob 可以操作/);
        await d.click('w', 'pm-bob', 'retry');
        await until('continue', () => executor.turns.length === 3 && !!executor.turns[2]?.end);
        await sessions.idle();
        assert.match(executor.turns[2]?.prompt ?? '', /the requester confirmed to continue/);
        assert.match(await wait(last, checks), /Registered/, 'the count starts again');
      }));
  });
}

describe('D-70, checks that the person is still there before waking', { timeout: 60_000, concurrency: true }, () => {
  it('the requester has left the group: does not carry on, and the card says so', async () => {
    const watcher = new FakeWatcher();
    const t = await setup((drivers.find(([n]) => n === '飞书') as (typeof drivers)[number])[1], { watcher });
    try {
      await t.sessions.recover();
      t.executor.act = async (req) => void (await wait(req, checks));
      await t.d.say('w', 'pm-bob', '修翻页', true);
      await until('finished', () => !!t.executor.turns[0]?.end);
      await t.sessions.idle();
      const { adapter } = t.d;
      const space = adapter.space.bind(adapter);
      adapter.space = async (s) => {
        const info = await space(s);
        return { ...info, members: info.members.filter((m) => m.id !== 'on_pm') };
      };
      watcher.now = { ...watcher.now, checks: 'failed' };
      await until('written on the card', () => said(t.d, 'w').includes('pm-bob 已不在该群组，任务未自动继续'));
      assert.equal(t.executor.turns.length, 1);
    } finally {
      t.sessions.stop();
      t.d.close();
    }
  });
});
