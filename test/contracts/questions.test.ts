// Contract tests for D-132: a turn can end with its answer and the agent's questions on the same card, all answered at
// once; the options count until they are used or the conversation moves on, in the thread and in the main chat alike.
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import type { Question, TurnRequest } from '../../src/contracts/index.ts';
import { type Driver, drivers, type Played, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

const option = (label: string, description = '') => ({ label, description });
const PAGE: Question = { question: '每页几条？', options: [option('20 条', '和现在一样'), option('50 条')] };
const EXTRA: Question = {
  question: '还要补什么？',
  options: [option('测试'), option('文档'), option('示例')],
  multiSelect: true,
};
const NAME: Question = { question: '叫什么名字？', options: [] };
const FOUND = '翻页少一条的原因找到了：起点多加了 1。';
const BOTH = { said: FOUND, questions: [PAGE, EXTRA] };
const ONE = { said: FOUND, questions: [PAGE] };
const said = (d: Driver, place: string) => d.brainTexts(place).join('\n');
/** How many messages in the main chat still offer options. */
const offers = (db: DatabaseSync) => db.prepare(`SELECT 1 FROM replies WHERE view_json LIKE '%"offers"%'`).all().length;
const isFront = (r: TurnRequest) => !!r.readTools;

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-132, answer and questions together: ${name}`, { timeout: 90_000, concurrency: true }, () => {
      const scene = async (
        plays: { front?: ((r: TurnRequest) => Promise<Played> | Played)[]; task: Played[] },
        f: (t: Awaited<ReturnType<typeof setup>> & { tasks: () => TurnRequest[] }) => Promise<void>,
      ) => {
        const t = await setup(make);
        const { front = [], task } = plays;
        t.executor.play = async (r) => (isFront(r) ? ((await front.shift()?.(r)) ?? 'NO_REPLY') : task.shift());
        try {
          await f({ ...t, tasks: () => t.executor.turns.filter((r) => !isFront(r)) });
        } finally {
          t.d.close();
        }
      };
      const start = async (r: TurnRequest) => {
        await r.tools?.find((t) => t.name === 'start_task')?.call({ title: '修复翻页' });
        return '开始修了。';
      };
      const tell = async (r: TurnRequest) => {
        await r.tools?.find((t) => t.name === 'send_to_task')?.call({ task: 1 });
        return undefined;
      };

      it('INV-03: the answer and all questions are on one card and are submitted together, only by the requester and only when complete; words do as well as options; the answer stays afterwards', () =>
        scene(
          { task: [BOTH, { said: FOUND, questions: [PAGE, NAME] }, ONE, '已改好'] },
          async ({ d, tasks, sessions }) => {
            await d.say('a', 'pm-bob', '修翻页', true);
            await until('asks', () => said(d, 'a').includes('还要补什么？'));
            assert.match(said(d, 'a'), /起点多加了 1[\s\S]*每页几条？[\s\S]*20 条[\s\S]*还要补什么？/);
            const all = { q0: ['1'], q1: ['0', '2'] };
            assert.match(await d.click('a', 'qa-amy', 'submit', all), /仅 pm-bob 可以回答/);
            assert.match(await d.click('a', 'pm-bob', 'submit', { q0: ['1'] }), /请先回答全部问题/);
            assert.match(await d.click('a', 'pm-bob', 'submit', { ...all, q0: ['7'] }), /请先回答全部问题/);
            await sessions.idle();
            assert.equal(tasks().length, 1, 'none of these counted');
            assert.match(await d.click('a', 'pm-bob', 'submit', all), /已提交/);
            await until('asks again', () => said(d, 'a').includes('叫什么名字？'));
            await sessions.idle();
            assert.equal(tasks().length, 2, 'one round for all answers');
            assert.match(tasks()[1]?.prompt ?? '', /- 每页几条？ 50 条\n- 还要补什么？ 测试、示例\n/);
            assert.match(said(d, 'a'), /pm-bob 回答了：50 条；测试、示例。/);
            assert.match(said(d, 'a'), /起点多加了 1/, 'the answer given with the questions is still there');
            assert.match(await d.click('a', 'pm-bob', 'submit', { q0: ['1'] }), /请先回答全部问题/);
            assert.match(
              await d.click('a', 'pm-bob', 'submit', { q0: '30 条', q1: 'page_size', more: '顺便改标题' }),
              /已提交/,
            );
            await until('asks a single one', () => tasks().length === 3);
            await sessions.idle();
            assert.match(
              tasks()[2]?.prompt ?? '',
              /- 每页几条？ \(in their own words\) 30 条\n- 叫什么名字？ .*page_size\nBesides the questions, they said: 顺便改标题\n/,
            );
            assert.match(said(d, 'a'), /pm-bob 回答了：「30 条」；「page_size」。另外补充：「顺便改标题」。/);
            assert.match(await d.click('a', 'qa-amy', 'submit', { q0: '都行' }), /仅 pm-bob 可以回答/);
            assert.match(await d.click('a', 'pm-bob', 'submit', { q0: ' ' }), /请先回答全部问题/);
            assert.match(await d.click('a', 'pm-bob', 'submit', { q0: '看屏幕高度' }), /已提交/);
            await until('carries on', () => said(d, 'a').includes('已改好'));
            await sessions.idle();
            assert.match(tasks()[3]?.prompt ?? '', /- 每页几条？ \(in their own words\) 看屏幕高度\n/);
          },
        ));

      it('once the requester says something new instead, the options no longer count; a word from someone else changes nothing', () =>
        scene({ task: [ONE, '不清楚', '按新的说法改好了'] }, async ({ d, db, tasks, sessions }) => {
          const open = () => db.prepare(`SELECT 1 FROM replies WHERE view_json LIKE '%"asking"%'`).all().length;
          await d.say('a', 'pm-bob', '修翻页', true);
          await until('asks', () => said(d, 'a').includes('每页几条？'));
          await d.say('a', 'qa-amy', '顺便问下进度', true);
          await until('answered her', () => said(d, 'a').includes('不清楚'));
          await sessions.idle();
          assert.equal(open(), 1, 'still waiting for pm-bob');
          await d.say('a', 'pm-bob', '别改了，先看另一个', true);
          await until('answered', () => said(d, 'a').includes('按新的说法改好了'));
          await sessions.idle();
          assert.equal(open(), 0);
          assert.equal(tasks().length, 3);
        }));

      it('the main chat offers the same options: choosing there answers the task, and answering there in words takes them back', () =>
        scene(
          {
            front: [start, () => '翻页的原因找到了，要定两件事。', () => '还要定一件事。', tell],
            task: [BOTH, ONE, '已改好'],
          },
          async (t) => {
            const { d, tasks, sessions } = t;
            await d.say('chat', 'pm-bob', '修翻页', true);
            await until('passed on', () => said(d, 'chat').includes('还要补什么？'));
            await sessions.idle();
            assert.match(said(d, 'chat'), /要定两件事/);
            const all = { q0: ['0'], q1: ['1'] };
            assert.match(await d.click('chat', 'qa-amy', 'submit', all), /仅 pm-bob 可以回答/);
            assert.match(await d.click('chat', 'pm-bob', 'submit', all), /已提交/);
            await until('asks again', () => said(d, 'chat').includes('还要定一件事'));
            await sessions.idle();
            assert.match(tasks()[1]?.prompt ?? '', /- 每页几条？ 20 条\n- 还要补什么？ 文档\n/);
            assert.match(said(d, 'chat'), /pm-bob 回答了：20 条；文档。/);
            assert.equal(offers(t.db), 1);
            await d.say('chat', 'pm-bob', '50 条吧', true);
            await until('carries on', () => said(d, 'task1').includes('已改好'));
            await sessions.idle();
            assert.equal(offers(t.db), 0);
            assert.equal(tasks().length, 3);
          },
        ));

      it('a single question has its options as buttons below the answer; clicked in the thread, the main chat takes its options back; if the front says nothing, the service passes on the answer itself', () =>
        scene({ front: [start], task: [ONE, '已改好'] }, async ({ d, db, tasks, sessions }) => {
          await d.say('chat', 'pm-bob', '修翻页', true);
          await until('passed on', () => said(d, 'chat').includes('每页几条？'));
          await sessions.idle();
          assert.match(said(d, 'chat'), /起点多加了 1/);
          assert.equal(offers(db), 1);
          assert.match(said(d, 'task1'), /起点多加了 1[\s\S]*每页几条？/);
          assert.match(await d.click('task1', 'pm-bob', 'pick:0:1'), /已选择 50 条/);
          await until('carries on', () => said(d, 'task1').includes('已改好'));
          await sessions.idle();
          assert.equal(offers(db), 0);
          assert.equal(tasks().length, 2);
          assert.match(tasks()[1]?.prompt ?? '', /- 每页几条？ 50 条\n/);
        }));
    });
  }
});
