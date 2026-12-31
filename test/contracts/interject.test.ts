// Contract tests for adding to a running task (D-70): what the requester adds goes to the turn in progress; the old
// card stops at that moment and later progress goes to a new one below the message; others queue and are told why
// (INV-14); nothing is lost in any case.
// Both channels run the same script with a fake executor; whether a real agent reads it is in the scenario tests.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { type Driver, drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';
import type { MockFeishu } from '../support/mock-feishu.ts';

after(removeDirs);

const said = (d: Driver, thread: string) => d.brainTexts(thread).join('\n');
const MOVED = /已收到补充，后续进度见下方新卡片/;
const UNREAD = /已收到补充，当前步骤完成后处理/;
/** Feishu can count the cards in a thread; the terminal prints a new line at every update. */
const cards = (d: Driver, thread: string, n: number, why: string) => {
  if ('mock' in d) assert.equal(d.brainTexts(thread).length, n, why);
};

for (const [name, make] of drivers) {
  describe(`D-70, adding to a running task: ${name}`, { timeout: 60_000, concurrency: true }, () => {
    const scene = async (f: (t: Awaited<ReturnType<typeof setup>>) => Promise<void>) => {
      const t = await setup(make);
      try {
        await f(t);
      } finally {
        t.d.close();
      }
    };

    it('what the requester adds goes to the turn in progress without starting another; later progress goes to a new card below the message', () =>
      scene(async ({ d, db, executor, sessions }) => {
        await d.say('a', 'pm-bob', '修翻页 hear sleep=300', true);
        await until('started', () => executor.turns.length === 1);
        await d.say('a', 'pm-bob', '每页条数也改成 50', true);
        await until('finished', () => !!executor.turns[0]?.end);
        await sessions.idle();
        assert.equal(executor.turns.length, 1);
        assert.equal(executor.added.length, 1);
        assert.match(
          executor.added[0]?.a.text ?? '',
          /pm-bob added this while the task is running[\s\S]*\n每页条数也改成 50$/,
        );
        assert.deepEqual(
          db
            .prepare('SELECT status FROM turns ORDER BY id')
            .all()
            .map((r) => r.status),
          ['done', 'joined'],
        );
        cards(d, 'a', 2, '原来的和挪下来的');
        if ('mock' in d) {
          const [before = '', now = ''] = d.brainTexts('a');
          assert.match(before, MOVED);
          assert.doesNotMatch(before, /th_button/, 'the one stopped at that moment has no buttons');
          assert.match(now, /答复 pm-bob/);
          assert.doesNotMatch(now, /已收到补充/, 'once read, this is no longer shown');
          assert.doesNotMatch(
            before + now,
            /每页条数/,
            'the added words are right above, so the card does not repeat them',
          );
        }
      }));

    it('INV-14: not a word from others reaches the turn in progress; they queue, are told why, and run with their own permissions', () =>
      scene(async ({ d, executor, sessions }) => {
        await d.say('b', 'pm-bob', '修翻页 sleep=1500', true);
        await until('started', () => executor.turns.length === 1);
        await d.say('b', 'qa-amy', '顺便把导出也删了', true);
        await until('says why', () =>
          /pm-bob 的任务正在运行，完成后自动处理这条消息。[\s\S]*不会并入 pm-bob 的任务/.test(said(d, 'b')),
        );
        await d.say('b', 'qa-amy', '还有搜索', true);
        await until('how many are ahead', () => /前面一共有 2 个任务/.test(said(d, 'b')));
        await until('all finished', () => executor.turns.length === 3 && !!executor.turns[2]?.end);
        await sessions.idle();
        assert.ok(!executor.added.some(({ a }) => a.text.includes('导出')), "did not reach pm-bob's turn");
        assert.equal(executor.turns[1]?.commander.name, 'qa-amy');
        assert.deepEqual(
          executor.turns.slice(1).map((t) => t.prompt),
          ['顺便把导出也删了', '还有搜索'],
        );
        assert.doesNotMatch(said(d, 'b').split('\n').at(-1) ?? '', /排队中/);
        assert.doesNotMatch(said(d, 'b'), MOVED, "others speaking does not move pm-bob's card");
      }));

    it('the turn ended before reading it: another turn starts automatically, and both cards say so', () =>
      scene(async ({ d, executor, sessions }) => {
        await d.say('c', 'pm-bob', '修翻页 deaf sleep=800', true);
        await until('started', () => executor.turns.length === 1);
        await d.say('c', 'pm-bob', '每页条数也改成 50', true);
        await until('another turn starts', () => executor.turns.length === 2);
        await sessions.idle();
        assert.equal(executor.added.length, 1, 'it was handed in');
        assert.equal(executor.turns[1]?.prompt, '每页条数也改成 50');
        assert.match(said(d, 'c'), /补充没有赶上这个任务，将在下方单独处理/);
        assert.match(said(d, 'c'), /前一个任务已结束，这条补充单独处理/);
        cards(d, 'c', 3, '原来的、补充后的，和单独做的');
      }));

    it('adding several times: each card keeps the steps and the half-written answer of that moment, the step in progress moves to the last card, and only that one can be clicked', () =>
      scene(async ({ d, executor, sessions }) => {
        await d.say('m', 'pm-bob', '修翻页 steps sleep=20000', true);
        await until('lists the steps', () => said(d, 'm').includes('正在看分页'));
        if ('mock' in d)
          await until('writes the beginning of the answer', () => said(d, 'm').includes('翻页时少了一条'));
        for (const [i, text] of ['第一句补充', '第二句补充'].entries()) {
          await d.say('m', 'pm-bob', text, true);
          await until('a new card', () => !('mock' in d) || d.brainTexts('m').length === i + 2);
          await until('says it was received', () =>
            UNREAD.test('mock' in d ? (d.brainTexts('m').at(-1) ?? '') : said(d, 'm')),
          );
        }
        if ('mock' in d) {
          const [first = '', second = '', last = ''] = d.brainTexts('m');
          for (const t of [first, second]) {
            assert.match(t, MOVED);
            assert.match(t, /看分页的写法/);
            assert.doesNotMatch(t, /th_button/);
            assert.doesNotMatch(t, UNREAD);
          }
          assert.match(first, /翻页时少了一条/, 'the half-written answer stays');
          assert.doesNotMatch(second + last, /翻页时少了一条/, 'what was written is not repeated');
          assert.match(last, /看分页的写法[\s\S]*"th_button":"stop"/);
        }
        await d.click('m', 'pm-bob', 'stop');
        await until('stopped', () => !!executor.turns[0]?.end);
        await sessions.idle();
        assert.match(said(d, 'm'), /由 pm-bob 停止/);
        if ('mock' in d) assert.doesNotMatch(d.brainTexts('m').at(-1) ?? '', UNREAD);
      }));

    it('answered with only background jobs left: the card says what it waits for and no longer offers Stop; "Stop waiting" counts as done', () =>
      scene(async ({ d, db, executor, sessions }) => {
        await d.say('g', 'pm-bob', '修翻页 bg', true);
        await until('says what it waits for', () => /还有 1 个后台任务在运行/.test(said(d, 'g')));
        assert.match(said(d, 'g'), /第一版已经改好/);
        assert.match(said(d, 'g'), /跑全量测试/);
        assert.match(said(d, 'g'), /不再等待/);
        await d.click('g', 'pm-bob', 'stop');
        await until('end', () => !!executor.turns[0]?.end);
        await sessions.idle();
        if ('mock' in d) {
          const now = d.brainTexts('g').at(-1) ?? '';
          assert.match(now, /第一版已经改好/);
          assert.doesNotMatch(now, /"th_button":"stop"|后台任务/);
        }
        assert.doesNotMatch(said(d, 'g'), /已停止|由 pm-bob 停止/);
        assert.equal(db.prepare('SELECT status FROM turns').get()?.status, 'done');
      }));

    it('adding after the answer: the earlier answer stays on its card, and the new one has only what came later', () =>
      scene(async ({ d, executor, sessions }) => {
        await d.say('n', 'pm-bob', '修翻页 bg', true);
        await until('finished answering', () => said(d, 'n').includes('还有 1 个后台任务在运行'));
        await d.say('n', 'pm-bob', '每页条数也改成 50', true);
        await until('finished', () => !!executor.turns[0]?.end);
        await sessions.idle();
        assert.equal(executor.turns.length, 1);
        if (!('mock' in d)) return;
        const [before = '', now = ''] = d.brainTexts('n');
        cards(d, 'n', 2, '原来的和新的');
        assert.match(before, /第一版已经改好/);
        assert.doesNotMatch(before, /th_button|后台任务/);
        assert.match(now, /答复 pm-bob/);
        assert.doesNotMatch(now, /第一版已经改好|"th_button":"stop"|后台任务/);
      }));

    it('the old card cannot be changed: no extra message for it, and the new one keeps updating', () =>
      scene(async ({ d, executor, sessions }) => {
        if (!('mock' in d)) return;
        const { mock } = d as unknown as { mock: MockFeishu };
        await d.say('x', 'pm-bob', '修翻页 hear sleep=300', true);
        await until('the card was sent', () => d.brainTexts('x').length === 1);
        await new Promise((r) => setTimeout(r, 300));
        const card = [...mock.cards.keys()].at(-1);
        mock.fail(`PUT /cards/${card}`, ...Array(6).fill('status500'));
        await d.say('x', 'pm-bob', '每页条数也改成 50', true);
        await until('finished', () => !!executor.turns[0]?.end);
        await sessions.idle();
        assert.ok(mock.faultsLeft < 6, 'it really failed');
        cards(d, 'x', 2, '没有多发');
        assert.match(d.brainTexts('x').at(-1) ?? '', /答复 pm-bob/);
      }));

    it('what is said after Stop does not go to the stopped turn; what was added before is not lost either', () =>
      scene(async ({ d, executor, sessions }) => {
        await d.say('s', 'pm-bob', '修翻页 deaf sleep=20000', true);
        await until('started', () => executor.turns.length === 1);
        await d.say('s', 'pm-bob', '第一句补充', true);
        await until('received', () => UNREAD.test(said(d, 's')));
        await d.click('s', 'pm-bob', 'stop');
        await until('the addition is handled separately', () => !!executor.turns[1]?.end);
        await sessions.idle();
        assert.match(said(d, 's'), /由 pm-bob 停止/);
        assert.equal(executor.turns[1]?.prompt, '第一句补充');
      }));

    it('the service restarts after something was added: the resumed turn reads it too, and there is still only one turn', () =>
      scene(async ({ d, executor, restart }) => {
        await d.say('r', 'pm-bob', '修翻页 stuck-once hear deaf-once', true);
        await until('started', () => executor.turns.length === 1);
        await d.say('r', 'pm-bob', '每页条数也改成 50', true);
        await until('received', () => executor.added.length === 1);
        await new Promise((r) => setTimeout(r, 300));
        executor.added.length = 0;
        const again = restart();
        await again.recover();
        await again.idle();
        assert.equal(executor.turns.length, 2, 'the original turn and the resumed one');
        assert.match(executor.added[0]?.a.text ?? '', /每页条数也改成 50/);
        cards(d, 'r', 2, '重启后接着更新新的那张');
        assert.match(d.brainTexts('r').at(-1) ?? '', 'mock' in d ? /服务重启过/ : /./);
      }));
  });
}
