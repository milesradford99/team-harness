// Contract tests for D-105: how a bot with backup accounts waits and carries on when an account's quota runs out. Both
// channels run the same script; the executor and the account picker are fake.
// The real Claude Code, the admin card and moving a conversation are in the scenario test switch-account.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { type AccountState, ScheduleStore } from '../../src/session/index.ts';
import { type Driver, drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

const text = (d: Driver, thread: string) => d.brainTexts(thread).join('\n');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3600_000;
const SPENT = 'Claude 账号的 5 小时额度已用完';
const asking = (ms = HOUR): AccountState => ({ ready: false, said: SPENT, resetsAt: Date.now() + ms, asking: true });
const all = (ms: number): AccountState => ({
  ...{ ready: false, said: '全部账号的额度都已用完', resetsAt: Date.now() + ms, asking: false },
});

for (const [name, make] of drivers) {
  describe(`D-105, waiting for an account: ${name}`, { timeout: 60_000, concurrency: true }, () => {
    type Scene = Awaited<ReturnType<typeof setup>> & { account: { now: AccountState; model?: string | undefined } };
    const scene = async (f: (t: Scene) => Promise<void>) => {
      const account: Scene['account'] = { now: { ready: true, spare: false } };
      const state = (_: string, model?: string) => {
        account.model = model;
        return account.now;
      };
      const t = await setup(make, { accounts: { holds: true, state }, retryAfterMs: [50, 50] });
      try {
        await t.sessions.recover();
        await f({ ...t, account });
      } finally {
        t.sessions.stop();
        t.d.close();
      }
    };

    it('while waiting for an admin, no agent starts and every message says what it is waiting for; after the switch they run in order, except the stopped ones', () =>
      scene(async ({ d, executor, sessions, account }) => {
        Object.assign(executor, { broken: SPENT, resetsAt: Date.now() + HOUR });
        account.now = asking();
        await d.say('a', 'pm-bob', '看一下', true);
        const waits = /5 小时额度已用完，等待管理员切换账号，(\d\d-\d\d )?\d\d:\d\d 恢复后自动继续/;
        await until('waits without starting an agent', () => waits.test(text(d, 'a')));
        await d.say('b', 'pm-bob', '不用做了', true);
        await d.say('chat', 'qa-amy', '第一句', true);
        await d.say('chat', 'qa-amy', '第二句', true);
        await until('a quick reply in the main chat', () => waits.test(text(d, 'chat')));
        await until('all four count as waiting', () => sessions.waitingAccount(undefined) === 4);
        assert.equal(await d.click('b', 'pm-bob', 'stop'), '已取消');
        await pause(200);
        assert.equal(executor.turns.length, 0);

        executor.broken = '';
        account.now = { ready: true, spare: true };
        sessions.accountReady();
        await until('everything is done', () => executor.turns.length === 3);
        await sessions.idle();
        const chat = executor.turns.map((t) => t.prompt).filter((p) => p.includes('<message'));
        assert.match(chat[0] ?? '', /第一句/);
        assert.match(chat[1] ?? '', /第二句/);
        assert.match(text(d, 'a'), /答复 pm-bob/);
        assert.equal(sessions.waitingAccount(undefined), 0);
      }));

    it('automatic switching: carries on at once with the same card; a task that uses up several accounts in a row stops at the limit and says why', () =>
      scene(async ({ d, executor }) => {
        executor.act = async (r) => {
          account(r.prompt.includes('一直') || executor.turns.length === 1);
        };
        const account = (out: boolean) => Object.assign(executor, { broken: out ? SPENT : '', resetsAt: Date.now() });
        await d.say('c', 'pm-bob', '看一下', true);
        await until('switched and carries on', () => text(d, 'c').includes('答复 pm-bob：第 2 轮'));
        assert.doesNotMatch(text(d, 'c'), /未完成/);
        if ('mock' in d) assert.equal(d.brainTexts('c').length, 1, 'only one card');
        await d.say('e', 'pm-bob', '一直用完', true);
        await until('came to a stop', () => text(d, 'e').includes(`账号额度已连续用完 3 次，任务已停止：${SPENT}`));
        await pause(200);
        assert.equal(executor.turns.length, 5);
      }));

    it('when every account is out and the reset is more than a day away, it does not wait and says when that is; if another account is left, it still waits for an admin', () =>
      scene(async ({ d, executor, account }) => {
        account.now = all(30 * HOUR);
        await d.say('f', 'pm-bob', '看一下', true);
        await until('does not wait', () => /全部账号的额度都已用完，\d\d-\d\d \d\d:\d\d 恢复/.test(text(d, 'f')));
        assert.doesNotMatch(text(d, 'f'), /自动继续/);
        account.now = asking(100 * HOUR);
        await d.say('g', 'pm-bob', '看一下', true);
        await until('waits for an admin', () => text(d, 'g').includes('等待管理员切换账号'));
        account.now = all(2 * HOUR);
        await until('the backup is used up too, and the words change', () =>
          text(d, 'g').includes('全部账号的额度都已用完'),
        );
        assert.equal(executor.turns.length, 0);
      }));

    it('the result of a task does not wait meanwhile: the service sends it to the requester as is', () =>
      scene(async ({ d, executor, account }) => {
        executor.play = async (r) => {
          if (!r.readTools) {
            // The account ran out at the very end of the task, so the front desk cannot speak.
            account.now = asking();
            Object.assign(executor, { broken: SPENT, resetsAt: undefined });
            return '翻页修好了';
          }
          await r.tools?.find((x) => x.name === 'start_task')?.call({ title: '修翻页' });
          return '开始修了';
        };
        await d.say('chat', 'pm-bob', '修一下翻页', true);
        await until('the result is in', () => text(d, 'chat').includes('翻页修好了'));
      }));

    it('D-101: a scheduled task that speaks only when there is news stays silent while waiting and runs as usual after the switch', () =>
      scene(async ({ d, executor, account, db, sessions }) => {
        const daily = { title: '每日汇总', what: '汇总', cron: '0 9 * * *', report: 'news' };
        executor.play = async (r) => {
          if (r.prompt.includes('This is an automatic run')) return '合并了 3 个 PR';
          await r.tools?.find((x) => x.name === 'schedule_task')?.call(daily);
          return '已起草';
        };
        await d.say('chat', 'pm-bob', '以后每天汇总一下', true);
        const store = new ScheduleStore(db);
        await until('drafted', () => store.all().length === 1);
        await sessions.idle();
        store.set(1, { model: { name: 'cheap-model' } });
        account.now = asking();
        assert.match(await d.click('chat', 'pm-bob', 'try'), /已启用/);
        await until('due, and waiting for an account', () => sessions.waitingAccount(undefined) === 1);
        await pause(300);
        assert.doesNotMatch(text(d, 'chat') + (d.printed?.() ?? ''), /等待管理员切换账号/);
        assert.equal(store.runs(1)[0]?.state, 'running');
        assert.equal(account.model, 'cheap-model', 'the quota is judged by its own model (D-107)');
        account.now = { ready: true, spare: true };
        sessions.accountReady();
        await until('ran and gave a conclusion', () => text(d, 'chat').includes('合并了 3 个 PR'));
      }));
  });
}
