// Contract tests for following pull requests (D-110): the service registers a pull request that the task pushed and
// named in its answer, and runs another turn in the same task when a change needs handling.
// Only one task follows a pull request (INV-23). Both channels run the same script; the executor and the code platform
// are fake.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { ChangeHead, ChangeState, TurnRequest } from '../../src/contracts/index.ts';
import { type Driver, drivers, OPEN, removeDirs, setup, stopped, until } from '../support/channel-drivers.ts';
import { FakeWatcher, PR, prOf, review, wait } from '../support/fake-forge.ts';

after(removeDirs);

const said = (d: Driver, thread: string) => d.brainTexts(thread).join('\n');
/** Long enough for several looks. */
const quiet = () => new Promise((r) => setTimeout(r, 400));
const DAY = 24 * 3600_000;
const follow = { what: 'follow', pr: PR };
/** Different branches and commits, and who pushed each. */
const other = (n: number): ChangeState => ({ ...OPEN, head: { sha: `bbb${n}`, branch: `feat/${n}` } });

type Scene = Awaited<ReturnType<typeof setup>> & {
  watcher: FakeWatcher;
  /** Says something and waits for the turn to finish. */
  ask: (thread: string, text: string, user?: string) => Promise<void>;
  /** This many turns have finished in all, and everything has stopped. */
  ran: (n: number) => Promise<void>;
  /** Waits until it is registered. */
  followed: (n?: number) => Promise<void>;
  waiting: () => Record<string, unknown>[];
};

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-110, following pull requests: ${name}`, { timeout: 60_000, concurrency: true }, () => {
      /** The answer is whatever follows `答：` in the command. pushed: the commits the task pushed itself. */
      const scene = async (
        f: (t: Scene) => Promise<void>,
        pushed: (key: string, h: ChangeHead) => boolean = () => true,
      ) => {
        const watcher = new FakeWatcher();
        const t = await setup(make, { watcher, pushed });
        const { d, db, executor, sessions } = t;
        executor.play = async (r) => /答：(.*)/.exec(r.prompt)?.[1] ?? '好了';
        const ran = async (n: number) => {
          await until(`${n} turns finished`, () => !!executor.turns[n - 1]?.end);
          await sessions.idle();
        };
        const ask = async (thread: string, text: string, user = 'pm-bob') => {
          const n = executor.turns.length;
          await d.say(thread, user, text, true);
          await ran(n + 1);
        };
        const waiting = () =>
          db.prepare(`SELECT * FROM waits WHERE status = 'waiting'`).all() as Record<string, unknown>[];
        const followed = (n = 1) => until(`${n} registered`, () => waiting().length === n);
        try {
          await sessions.recover();
          await f({ ...t, watcher, ask, ran, waiting, followed });
        } finally {
          t.sessions.stop();
          d.close();
        }
      };
      const last = (t: Scene): TurnRequest | undefined => t.executor.turns.at(-1);

      it('pushed and named in the answer means followed automatically; each of the three changes is handled once and following continues; a merge only updates the card', () =>
        scene(async (t) => {
          const { d, watcher, executor, ask, ran, followed, waiting } = t;
          await ask('w', `修翻页 答：已提交 ${PR}`);
          await followed();
          await until('written on the card', () => said(d, 'w').includes('正在关注 PR #12'));
          await quiet();
          assert.equal(executor.turns.length, 1, 'what was already there when registering is not a change');

          watcher.now = { ...watcher.now, checks: 'failed' };
          await ran(2);
          const turn = last(t);
          assert.equal(turn?.commander.name, 'pm-bob');
          assert.match(turn?.prompt ?? '', /PR #12 检查未通过 \(https:\/\/forge\.test/);
          assert.match(turn?.prompt ?? '', /Leave merging and closing to people[\s\S]*The original command:\n修翻页/);
          await quiet();
          assert.equal(executor.turns.length, 2, 'a failure on the same commit is reported only once');

          watcher.now = { ...watcher.now, conflict: true };
          await ran(3);
          assert.match(last(t)?.prompt ?? '', /PR #12 与目标分支有冲突 \(/);
          watcher.now = { ...watcher.now, feedback: [review('r1')] };
          await ran(4);
          assert.match(last(t)?.prompt ?? '', /PR #12 有新的评审意见 \(/);
          await quiet();
          assert.equal(executor.turns.length, 4);

          // A new commit that fails too is a new event. Things that happen together share one turn.
          const feedback = [review('r1'), review('c2', { kind: 'comment' })];
          watcher.now = {
            ...OPEN,
            head: { sha: 'aaa2', branch: 'fix/page' },
            conflict: false,
            feedback: [review('r1')],
          };
          await quiet();
          watcher.now = { ...watcher.now, conflict: true, feedback };
          await ran(5);
          assert.match(last(t)?.prompt ?? '', /与目标分支有冲突、有新的评审意见/);

          assert.equal(waiting().length, 1, 'it is the same follow throughout');
          watcher.now = { ...watcher.now, state: 'merged' };
          await until('ended', () => said(d, 'w').includes('PR #12 已合并，关注已结束'));
          await quiet();
          assert.equal(executor.turns.length, 5, 'a merge does not need to wake the task');
          assert.equal(waiting().length, 0);
        }));

      it('only mentioned but not pushed means not followed; neither is one from a failed turn', () =>
        scene(
          async (t) => {
            const { executor, ask, waiting, watcher } = t;
            await ask('w', `看看这个 答：参考 ${PR}`);
            await quiet();
            assert.equal(waiting().length, 0);
            assert.equal(watcher.looks, 1, 'checked whether it was pushed from here');
            executor.broken = '模型服务无响应';
            await ask('x', `修翻页 答：${prOf('acme/order-service', 13)}`);
            await quiet();
            assert.equal(waiting().length, 0);
          },
          (_, h) => h.sha !== OPEN.head.sha,
        ));

      it('a repository the group cannot read is not followed, and following stops when access is withdrawn (INV-04)', () =>
        scene(async (t) => {
          const { d, grants, watcher, ask, followed, waiting } = t;
          await ask('w', `修翻页 答：${prOf('acme/secret')}`);
          await quiet();
          assert.equal(watcher.looks, 0);
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          grants.register('forge', [], []);
          await until('stopped', () => said(d, 'w').includes('已停止关注'));
          assert.equal(waiting().length, 0);
        }));

      it('only one task follows a pull request: neither automatic nor tool registration works for a later one, and a change wakes only one (INV-23)', () =>
        scene(async (t) => {
          const { d, db, watcher, executor, ask, ran, followed, waiting } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          await ask('x', `也修翻页 答：${PR}`, 'qa-amy');
          await until('says who is following', () => said(d, 'x').includes('PR #12 已由其他任务关注'));
          for (const c of [follow, { what: 'checks', pr: PR, minutes: 5, next: 'x' }])
            assert.match(
              await wait(last(t), c),
              /^错误：PR #12 is already followed by another task, and only one task can follow/,
            );
          assert.equal(waiting().length, 1);
          assert.throws(
            () =>
              db.exec(`INSERT INTO waits (turn_id, thread_key, kind, change_key, until, next)
                     SELECT turn_id, 'x', kind, change_key, until, next FROM waits WHERE status = 'waiting'`),
            /UNIQUE/,
            'the database stops simultaneous registrations',
          );
          watcher.now = { ...watcher.now, checks: 'failed' };
          await ran(3);
          await quiet();
          assert.equal(executor.turns.length, 3);
          assert.equal(last(t)?.commander.name, 'pm-bob');
          // Once the first is cancelled, another task can register; a cancelled one does not come back by itself.
          await d.click('w', 'qa-amy', 'unfollow');
          await until('says who', () => said(d, 'w').includes('由 qa-amy 取消关注 PR #12'));
          await ask('w', `再改一下 答：${PR}`);
          await quiet();
          assert.equal(waiting().length, 0);
          assert.match(await wait(executor.turns[1], follow), /^Now following PR #12/);
          assert.equal(waiting().length, 1);
        }));

      it('comments it wrote while running, comments from passers-by and ones without text do not count; one from the same account while it was not running does', () =>
        scene(async (t) => {
          const { watcher, executor, ask, ran, followed } = t;
          const start = Date.now();
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          const skip = [
            review('r1', { empty: true }),
            review('r2', { trusted: false }),
            review('r3', { byAuthor: true, at: start }),
          ];
          watcher.now = { ...OPEN, feedback: skip };
          await quiet();
          assert.equal(executor.turns.length, 1);
          watcher.now = { ...OPEN, feedback: [...skip, review('r4', { byAuthor: true, at: Date.now() + 3600_000 })] };
          await ran(2);
        }));

      it('checks that never started (quota used up) do not wake it; a real failure does', () =>
        scene(async (t) => {
          const { watcher, executor, ask, ran, followed } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          watcher.now = { ...OPEN, checks: 'unstarted' };
          await quiet();
          assert.equal(executor.turns.length, 1);
          watcher.now = { ...OPEN, checks: 'failed' };
          await ran(2);
        }));

      it('a task busy with something else is not disturbed; it is handled afterwards and not missed', () =>
        scene(async (t) => {
          const { d, watcher, executor, ask, ran, followed } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          let done = () => {};
          executor.play = () => new Promise((r) => (done = () => r('好了')));
          await d.say('w', 'pm-bob', '再加个测试', true);
          await until('started', () => executor.turns.length === 2);
          watcher.now = { ...OPEN, checks: 'failed' };
          await quiet();
          assert.equal(executor.turns.length, 2);
          executor.play = async () => '修好了';
          done();
          await ran(3);
          assert.match(last(t)?.prompt ?? '', /检查未通过/);
        }));

      it('following continues after a service restart, and changes made while it was down are not missed', () =>
        scene(async (t) => {
          const { sessions, restart, watcher, ask, ran, followed } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          sessions.stop();
          watcher.now = { ...OPEN, checks: 'failed' };
          const again = restart();
          await again.recover();
          await ran(2);
          await again.idle();
          again.stop();
        }));

      it('waiting for checks and following are one thing: when the result is in, it does the next step it wrote down and keeps following', () =>
        scene(async (t) => {
          const { d, watcher, executor, ask, ran, waiting } = t;
          executor.act = async (r) => {
            if (executor.turns.length === 1)
              await wait(r, { what: 'checks', pr: PR, minutes: 60, next: '通过后写发布说明' });
          };
          await ask('w', `修翻页 答：${PR}`);
          await until('both are recorded', () => waiting().length === 1 && waiting()[0]?.follow === 1);
          assert.equal(waiting()[0]?.kind, 'checks');
          await until('the card is waiting', () => said(d, 'w').includes('等待中：PR #12 的检查'));
          watcher.now = { ...OPEN, checks: 'passed' };
          await ran(2);
          assert.match(last(t)?.prompt ?? '', /检查全部通过[\s\S]*The next step you wrote down: 通过后写发布说明/);
          await until('keeps following', () => waiting()[0]?.kind === 'follow');
          watcher.now = { ...OPEN, checks: 'passed', conflict: true };
          await ran(3);
          assert.match(last(t)?.prompt ?? '', /有冲突/);
        }));

      it('after more turns of conversation, following is shown on the latest card and no longer on old ones; a change carries on from the latest card', () =>
        scene(async (t) => {
          const { d, db, watcher, ask, ran, followed, waiting } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          // The later answers no longer contain the URL.
          await ask('w', '为什么这么改 答：因为接口变了');
          await ask('w', '再加个测试 答：加好了');
          assert.equal(waiting().length, 1, 'it is the same follow throughout');
          assert.equal(waiting()[0]?.turn_id, 3);
          const following = () =>
            db
              .prepare(`SELECT id FROM replies WHERE json_array_length(view_json, '$.following') > 0`)
              .all()
              .map((r) => r.id);
          await until('only the latest says so', () => following().join() === '3');
          await until('written on the card', () => said(d, 'w').includes('正在关注 PR #12'));
          watcher.now = { ...OPEN, checks: 'failed' };
          await ran(4);
          assert.equal(db.prepare('SELECT reply_id FROM turns WHERE id = 4').get()?.reply_id, 3);
          assert.match(last(t)?.prompt ?? '', /The original command:\n再加个测试/);
        }));

      it('after someone else speaks in the thread, carrying on still uses the original requester (INV-03, INV-14)', () =>
        scene(async (t) => {
          const { watcher, ask, ran, followed, waiting } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          await ask('w', `看看进度 答：在等评审 ${PR}`, 'qa-amy');
          await quiet();
          assert.equal(waiting()[0]?.turn_id, 1);
          watcher.now = { ...OPEN, checks: 'failed' };
          await ran(3);
          assert.equal(last(t)?.commander.name, 'pm-bob');
        }));

      it('a question asked while carrying on holds back further changes; after someone else answers it in the thread, later changes are handled as usual', () =>
        scene(async (t) => {
          const { d, watcher, executor, ask, ran, followed } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          const { play } = executor;
          executor.play = async () => [
            { question: '用哪种', multiSelect: false, options: [{ label: '甲' }, { label: '乙' }] },
          ];
          watcher.now = { ...OPEN, checks: 'failed' };
          await ran(2);
          await until('asking a question', () => said(d, 'w').includes('用哪种'));
          executor.play = play;
          watcher.now = { ...watcher.now, conflict: true };
          await quiet();
          assert.equal(executor.turns.length, 2);
          await d.say('w', 'qa-amy', '用甲 答：好', true);
          await ran(4);
          assert.equal(last(t)?.commander.name, 'pm-bob');
          assert.match(last(t)?.prompt ?? '', /有冲突/);
        }));

      it("stopping a turn only pauses following: it resumes after the requester's next turn, and changes made meanwhile are not missed", () =>
        scene(async (t) => {
          const { d, watcher, executor, ask, ran, followed, waiting } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          const { play } = executor;
          executor.play = async (r) => void (await stopped(r));
          watcher.now = { ...OPEN, checks: 'failed' };
          await until('continued automatically', () => executor.turns.length === 2);
          await d.click('w', 'pm-bob', 'stop');
          await ran(2);
          await until('says it is paused', () => said(d, 'w').includes('已暂停关注 PR #12'));
          assert.equal(waiting().length, 1, 'still held, so another task cannot register it');
          watcher.now = { ...watcher.now, conflict: true };
          await quiet();
          assert.equal(executor.turns.length, 2, 'does not start moving by itself after being stopped');
          executor.play = play;
          await d.say('w', 'pm-bob', '接着做 答：好了', true);
          await ran(4);
          assert.match(last(t)?.prompt ?? '', /有冲突/);
          await until('recovery', () => said(d, 'w').includes('正在关注 PR #12'));
        }));

      it('stops after 7 days without changes, without waking the agent; only the requester can click "Keep following"', () =>
        scene(async (t) => {
          const { d, db, watcher, executor, ask, ran, followed, waiting } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          db.prepare('UPDATE waits SET moved_at = ?').run(Date.now() - 7 * DAY - 1000);
          await until('stopped', () => said(d, 'w').includes('PR #12 连续 7 天没有变化，已停止关注'));
          assert.equal(waiting().length, 0);
          assert.match(await d.click('w', 'qa-amy', 'refollow'), /仅 pm-bob 可以操作/);
          assert.match(await d.click('w', 'pm-bob', 'refollow'), /已继续关注/);
          await followed();
          assert.equal(executor.turns.length, 1);
          watcher.now = { ...OPEN, checks: 'failed' };
          await ran(2);
        }));

      it('stops after carrying on 20 times in a row and waits for the requester; after "Continue", the unhandled change is still handled', () =>
        scene(async (t) => {
          const { d, db, watcher, executor, ask, ran, followed } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          const { thread_key, thread_json, commander_json } = db.prepare('SELECT * FROM turns').get() as Record<
            string,
            string
          >;
          for (let i = 0; i < 20; i++)
            db.prepare(
              `INSERT INTO turns (thread_key, message_id, thread_json, commander_json, prompt, status, reply_id) VALUES (?, ?, ?, ?, 'x', 'done', 1)`,
            ).run(...([thread_key, `wake:x${i}`, thread_json, commander_json] as string[]));
          watcher.now = { ...OPEN, checks: 'failed' };
          await until('waits for the requester', () => said(d, 'w').includes('已连续自动继续 20 次，等待发起人确认'));
          await quiet();
          assert.equal(executor.turns.length, 1);
          await d.click('w', 'pm-bob', 'retry');
          await ran(3);
          assert.match(executor.turns[1]?.prompt ?? '', /the requester confirmed to continue/);
          assert.match(executor.turns[2]?.prompt ?? '', /检查未通过/);
        }));

      it('two pull requests pushed for one question: both are followed, changes at about the same time share a turn, and cancelling covers both', () =>
        scene(async (t) => {
          const { d, watcher, ask, ran, followed, waiting } = t;
          Object.assign(watcher.each, { 12: other(12), 13: other(13) });
          await ask('w', `修翻页 答：${PR} 和 ${prOf('acme/order-service', 13)}`);
          await followed(2);
          await until('all written', () => said(d, 'w').includes('正在关注 PR #12、PR #13'));
          Object.assign(watcher.each, { 12: { ...other(12), conflict: true }, 13: { ...other(13), conflict: true } });
          await ran(2);
          assert.match(last(t)?.prompt ?? '', /PR #12 与目标分支有冲突 \(.+\); PR #13 与目标分支有冲突/);
          assert.match(await d.click('w', 'pm-bob', 'unfollow'), /已取消关注/);
          assert.equal(waiting().length, 0);
        }));

      it('the platform cannot be reached when a turn ends: tries again later and then follows as usual', () =>
        scene(async (t) => {
          const { watcher, ask, followed, waiting } = t;
          watcher.broken = 'forge 返回 502';
          await ask('w', `修翻页 答：${PR}`);
          await quiet();
          assert.equal(waiting().length, 0);
          watcher.broken = '';
          await followed();
        }));

      it('looks less often the quieter it gets, skipping up to 15 rounds; after a change it looks every round again', () =>
        scene(async (t) => {
          const { db, watcher, ask, followed } = t;
          await ask('w', `修翻页 答：${PR}`);
          await followed();
          const count = async () => {
            const n = watcher.looks;
            await new Promise((r) => setTimeout(r, 1500));
            return watcher.looks - n;
          };
          db.prepare('UPDATE waits SET moved_at = ?').run(Date.now() - DAY);
          await quiet();
          const slow = await count();
          assert.ok(slow >= 1 && slow <= 3, `quiet for a day: looked ${slow} times in 1.5 seconds`);
          watcher.now = { ...OPEN, head: { sha: 'aaa2', branch: 'fix/page' } };
          await until(
            'saw it',
            () => Number(db.prepare('SELECT moved_at FROM waits').get()?.moved_at) > Date.now() - DAY / 2,
          );
          const fast = await count();
          assert.ok(fast > slow * 2, `just changed: looked ${fast} times`);
        }));
    });
  }

  describe('D-110: following pull requests, and tasks', { timeout: 60_000, concurrency: true }, () => {
    it('other tasks in the chat see which one is following; when the front desk stops a finished task, following is cancelled too', async () => {
      const watcher = new FakeWatcher();
      const [, make] = drivers.find(([n]) => n === '飞书') as (typeof drivers)[number];
      const t = await setup(make, { watcher, pushed: () => true });
      const { d, db, executor, sessions } = t;
      const use = async (r: TurnRequest, name: string, input: Record<string, unknown>) =>
        r.tools?.find((x) => x.name === name)?.call(input as never);
      let stopped = '';
      executor.play = async (r) => {
        if (!r.readTools) return `已提交 ${PR}`;
        const said = /<message [^>]*>\n(.*)\n<\/message>$/.exec(r.prompt)?.[1] ?? '';
        if (said.startsWith('派 ')) await use(r, 'start_task', { title: said.slice(2) });
        if (said.startsWith('停 ')) stopped = String(await use(r, 'stop_task', { task: 1 }));
        return '好。';
      };
      const waiting = () => db.prepare(`SELECT * FROM waits WHERE status = 'waiting'`).all();
      try {
        await sessions.recover();
        await d.say('chat', 'pm-bob', '派 修翻页', true);
        await until('registered', () => waiting().length === 1);
        await sessions.idle();
        await d.say('chat', 'pm-bob', '派 加导出', true);
        await until('says which one', () => said(d, 'task2').includes('PR #12 已由任务 #1“修翻页”关注'));
        await sessions.idle();
        await d.say('chat', 'pm-bob', '停 1', true);
        await until('stopped', () => !!stopped);
        assert.equal(stopped, '已停止 #1。');
        assert.equal(waiting().length, 0);
        await until('the card says so', () => said(d, 'task1').includes('由 pm-bob 取消关注 PR #12'));
        // Stopping does not mean "never follow again": a later push is followed as usual.
        await sessions.idle();
        await d.say('task1', 'pm-bob', '再改一下', true);
        await until('follows again', () => waiting().length === 1);
        // It asked a question while carrying on: stopping ends both the question and the following.
        await sessions.idle();
        const { play } = executor;
        executor.play = async (r) => (r.readTools ? play?.(r) : [{ question: '用哪种', options: [{ label: '甲' }] }]);
        watcher.now = { ...OPEN, checks: 'failed' };
        await until('asking a question', () => said(d, 'task1').includes('用哪种'));
        await sessions.idle();
        stopped = '';
        await d.say('chat', 'pm-bob', '停 1', true);
        await until('stopped', () => !!stopped);
        assert.equal(waiting().length, 0);
        const view = db
          .prepare(`SELECT view_json FROM replies ORDER BY id DESC`)
          .all()
          .map((r) => String(r.view_json));
        assert.ok(!view.some((v) => v.includes('"asking"')), 'the question ended too');
      } finally {
        sessions.stop();
        d.close();
      }
    });
  });
});
