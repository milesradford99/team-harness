// Contract tests for D-69: the front desk is read-only, hands out work, and hears about a task's questions and its end
// (INV-15). Both channels run the same script with a fake agent; the real one is in test/scenarios/front.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Question, TurnRequest } from '../../src/contracts/index.ts';
import { type Driver, drivers, feishuDriver, removeDirs, setup, stopped, until } from '../support/channel-drivers.ts';
import { offlineBook } from '../support/offline-notes.ts';

after(removeDirs);

type Scene = Awaited<ReturnType<typeof setup>>;
type Play = (req: TurnRequest) => Promise<string | Question[] | undefined> | string | Question[] | undefined;

const use = async (req: TurnRequest, name: string, input: Record<string, unknown>) => {
  const tool = req.tools?.find((t) => t.name === name);
  assert.ok(tool, `has the tool ${name}`);
  return tool.call(input as never);
};
const said = (d: Driver, place: string) => d.brainTexts(place).join('\n');
const FRONT = [
  ...['start_task', 'send_to_task', 'stop_task', 'answer_task'],
  ...['read_task', 'find_tasks', 'read_chat'],
];
const SCHEDULING = ['schedule_task', 'list_schedules', 'change_schedule'];
const isFront = (r: TurnRequest) => !!r.readTools;
const PAGE: Question[] = [
  {
    question: '默认每页几条？',
    multiSelect: false,
    options: [
      { label: '20 条', description: '' },
      { label: '50 条', description: '' },
    ],
  },
];

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-69, the front desk and tasks: ${name}`, { timeout: 90_000, concurrency: true }, () => {
      /** front and task are played turn by turn; then the front desk is silent and tasks echo the command. */
      const scene = async (
        plays: { front?: Play[]; task?: Play[] },
        f: (t: Scene & { fronts: () => TurnRequest[]; tasks: () => TurnRequest[] }) => Promise<void>,
        o: Parameters<typeof setup>[1] = {},
      ) => {
        const t = await setup(make, o);
        const { front = [], task = [] } = plays;
        t.executor.play = async (r) => (isFront(r) ? ((await front.shift()?.(r)) ?? 'NO_REPLY') : task.shift()?.(r));
        const turns = () => t.executor.turns;
        try {
          await f({ ...t, fronts: () => turns().filter(isFront), tasks: () => turns().filter((r) => !isFront(r)) });
        } finally {
          t.d.close();
        }
      };

      it('INV-15: answers directly in a private chat, with only the tools to read files, manage tasks and set up scheduled tasks; opens no thread', () =>
        scene({ front: [() => '分页的起点多加了 1。'] }, async ({ d, fronts, sessions }) => {
          await d.say('t', 'pm-bob', '大家好', false);
          await d.say('dm:pm-bob', 'pm-bob', '翻页为什么少一条', true);
          await until('answered', () => said(d, 'dm:pm-bob').includes('分页的起点多加了 1'));
          await sessions.idle();
          const [r] = fronts() as [TurnRequest];
          assert.equal(r.readOnly, true);
          assert.equal(r.webSearch, false);
          const names = r.tools?.map((x) => x.name);
          assert.deepEqual(names, [...FRONT, ...SCHEDULING]);
          assert.match(r.prompt, /<message from="pm-bob">\n翻页为什么少一条\n<\/message>$/);
          assert.match(r.guide ?? '', /private chat/);
          assert.equal(said(d, 'dm:pm-bob/task1'), '');
        }));

      it('INV-04: someone who is in no enabled group cannot chat privately', () =>
        scene({}, async ({ d, executor }) => {
          await d.say('dm:stranger', 'stranger', '在吗', true);
          await until('says why', () => said(d, 'dm:stranger').includes('无法使用'));
          assert.equal(executor.turns.length, 0);
        }));

      it('ordinary group: messages without an @ are only context; two jobs become two tasks, each with its card and thread, and the service fills in the original words and the requester', () =>
        scene(
          {
            front: [
              async (r) => {
                const first = await use(r, 'start_task', { title: '修复订单翻页', note: '“修一下”指订单列表翻页' });
                assert.match(first, /#1/);
                await use(r, 'start_task', { title: '排查对账慢' });
                return '翻页的问题正在修，对账为什么慢查到后告诉你。';
              },
              ...[1, 2].map(() => (r: TurnRequest) => {
                const n = /Task #(\d) "[^"]+", requested by pm-bob\.[\s\S]*Status: 已完成/.exec(r.prompt)?.[1];
                return n === '1' ? '翻页修好了，可以合并。' : '对账慢是因为没有索引。';
              }),
            ],
            task: [() => '已修复\n\n改了 list.go', () => '对账没有索引'],
          },
          async ({ d, tasks, fronts, sessions }) => {
            await d.say('chat', 'qa-amy', '订单列表翻页少一条', false);
            await d.say('chat', 'pm-bob', '修一下，另外看看对账为什么慢', true);
            await until('both results reported', () =>
              /可以合并[\s\S]*没有索引|没有索引[\s\S]*可以合并/.test(said(d, 'chat')),
            );
            await sessions.idle();
            assert.match(fronts()[0]?.prompt ?? '', /<recent_chat>\n\[qa-amy\] 订单列表翻页少一条\n<\/recent_chat>/);
            const [one, two] = tasks() as [TurnRequest, TurnRequest];
            assert.equal(one.commander.name, 'pm-bob');
            assert.match(one.prompt, /<recent_chat>[\s\S]*\[qa-amy\] 订单列表翻页少一条/);
            assert.match(one.prompt, /<note from="front desk agent">\n“修一下”指订单列表翻页\n<\/note>/);
            assert.match(one.prompt, /修一下，另外看看对账为什么慢$/);
            assert.ok(!one.readTools && !one.readOnly, 'a task can do the same as in a thread');
            assert.deepEqual(
              one.tools?.map((t) => t.name),
              ['wait', 'create_project', ...SCHEDULING, 'read_chat', 'read_tasks', 'message_task'],
            );
            assert.notEqual(one.sessionKey, two.sessionKey);
            assert.match(said(d, 'chat'), /翻页的问题正在修/);
            const opening = said(d, 'task1');
            // The terminal prints a multi-line message as is, with the thread name only on the first line.
            assert.match(opening, /pm-bob 的原话/);
            if ('mock' in d)
              assert.match(opening, /修一下，另外看看对账为什么慢[\s\S]*智能体的补充说明[\s\S]*“修一下”指/);
            assert.doesNotMatch(said(d, 'chat'), /NO_REPLY/);
            assert.match(said(d, 'task1'), /已修复/, "the task's own answers are in its thread");
            if (!('mock' in d)) return;
            assert.match(said(d, 'task1'), /已修复[\s\S]*改了 list.go/);
            const main = d.brainTexts('chat');
            assert.equal(main.length, 5, 'the front desk spoke three times, and each task has one line');
            assert.doesNotMatch(main.join(), /改了 list.go|"header"/, 'no task answers or title bars');
            for (const w of ['修复订单翻页', '排查对账慢'])
              assert.ok(
                main.some((x) => new RegExp(`\\[${w}\\]\\(\\S+openthreadid\\S+ · 已完成`).test(x)),
                `${w} has only one line`,
              );
            assert.equal(main.filter((x) => x.includes('<at id=ou_pm>')).length, 2, 'each result has an @');
          },
        ));

      it("passing on to an existing task: the requester's own message goes in at once, others queue with their own permissions, and a finished task carries on its conversation in a new message", () =>
        scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '修复翻页' })),
              async (r) => {
                assert.match(r.prompt, /<task id="1" title="修复翻页" owner="pm-bob" status="进行中/);
                assert.match(await use(r, 'send_to_task', { task: 1, note: '指每页条数' }), /after its current step/);
                return 'NO_REPLY';
              },
              async (r) => {
                assert.match(await use(r, 'send_to_task', { task: 1 }), /a request from pm-bob[\s\S]*separate round/);
                await assert.rejects(use(r, 'send_to_task', { task: 9 }), /no task #9\. Existing tasks: #1/);
                return 'NO_REPLY';
              },
            ],
          },
          async ({ d, executor, tasks, sessions }) => {
            await d.say('chat', 'pm-bob', '修翻页 hear sleep=1500', true);
            await until('the task starts', () => tasks().length === 1);
            await d.say('chat', 'pm-bob', '顺便改成 50', true);
            await until('handed in', () => executor.added.length === 1);
            assert.match(executor.added[0]?.a.text ?? '', /指每页条数[\s\S]*顺便改成 50$/);
            assert.doesNotMatch(said(d, 'task1'), /在下方新卡片中继续/, 'the card stays in place');
            await d.say('chat', 'qa-amy', '标题用英文', true);
            await until("someone else's runs in another turn", () => tasks().length === 2);
            await sessions.idle();
            assert.equal(tasks()[1]?.commander.name, 'qa-amy');
            assert.match(said(d, 'chat'), /已转给任务“修复翻页”/, 'says what it did');
            assert.match(said(d, 'task1'), 'mock' in d ? /qa-amy 的原话[\s\S]*标题用英文/ : /qa-amy 的原话/);
            // The link on the task's line moves to the latest message; that does not count as changing earlier words.
            const topic = () => said(d, 'task1').replace(/thread_position=-?\d+/g, '');
            const before = topic();
            executor.play = async (r) => {
              if (!isFront(r)) return '补充了 3 个测试';
              if (!r.prompt.includes('<message')) return '测试已补充。';
              await use(r, 'send_to_task', { task: 1 });
              return '好，一起加上。';
            };
            await d.say('chat', 'pm-bob', '再加个测试', true);
            await until('carried on to the end', () => said(d, 'chat').includes('测试已补充。'));
            await sessions.idle();
            assert.equal(tasks()[2]?.sessionKey, tasks()[0]?.sessionKey, 'still the same session');
            assert.ok(topic().startsWith(before), 'the earlier messages in the thread did not change');
            assert.match(topic().slice(before.length), /pm-bob 的原话[\s\S]*补充了 3 个测试/);
          },
        ));

      it('INV-15: when a task asks and the front desk has grounds, it answers for the requester, says it is not from them and shows the grounds in the thread; passing on and stopping are not available', () =>
        scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '修复翻页' })),
              async (r) => {
                assert.match(r.prompt, /<task_question>[\s\S]*默认每页几条？\n- 20 条\n- 50 条/);
                assert.equal(r.commander.name, 'pm-bob');
                await assert.rejects(use(r, 'send_to_task', { task: 1 }), /not something the user said/);
                await assert.rejects(use(r, 'stop_task', { task: 1 }), /Nobody asked for the task to stop/);
                await use(r, 'answer_task', { answer: '50 条', basis: 'qa-amy 说过列表都按 50 条来' });
                return 'NO_REPLY';
              },
            ],
            task: [() => PAGE, () => '已按 50 条修复'],
          },
          async ({ d, tasks, sessions }) => {
            await d.say('chat', 'qa-amy', '列表都按 50 条来', false);
            await d.say('chat', 'pm-bob', '修翻页', true);
            await until('the service sends it', () => said(d, 'chat').includes('已按 50 条修复'));
            await sessions.idle();
            assert.match(
              tasks()[1]?.prompt ?? '',
              /The requester did not say this themselves[\s\S]*Answer: 50 条[\s\S]*Basis: qa-amy/,
            );
            assert.match(said(d, 'task1'), /默认每页几条？[\s\S]*已根据聊天内容代为回答：50 条（依据：qa-amy 说过/);
            assert.doesNotMatch(said(d, 'chat'), /需要确认/);
          },
        ));

      it('when a task asks and the front desk has no grounds, it asks the requester in its own words, they reply directly and it passes that to the task; the question and the later answer are separate messages in the thread', () =>
        scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '修复翻页' })),
              () => '默认每页要 20 条还是 50 条？现在是 20 条。',
              async (r) => {
                assert.match(r.prompt, /status="等待回答/);
                assert.match(await use(r, 'send_to_task', { task: 1 }), /continues its earlier conversation/);
                return 'NO_REPLY';
              },
            ],
            task: [() => PAGE, () => '已按 50 条修复'],
          },
          async ({ d, tasks, sessions }) => {
            await d.say('chat', 'pm-bob', '修翻页', true);
            await until('asks the requester', () => said(d, 'chat').includes('默认每页要 20 条还是 50 条？'));
            await d.say('chat', 'pm-bob', '50 吧', true);
            await until('done', () => said(d, 'chat').includes('已按 50 条修复'));
            await sessions.idle();
            assert.match(tasks()[1]?.prompt ?? '', /50 吧$/);
            assert.match(said(d, 'task1'), /默认每页几条？[\s\S]*pm-bob 的原话[\s\S]*已按 50 条修复/);
            assert.doesNotMatch(said(d, 'chat'), /需要确认/, 'asked only once');
            if ('mock' in d) assert.equal(d.brainTexts('task1').length, 5, 'line, words, question, answer, result');
          },
        ));

      it('after answering for them 3 times in a row it must ask the requester; if it does not, the service does', () => {
        const answer: Play = async (r) => void (await use(r, 'answer_task', { answer: '20 条', basis: '上文' }));
        return scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '修复翻页' })),
              ...[answer, answer, answer],
              async (r) =>
                void (await assert.rejects(use(r, 'answer_task', { answer: '1', basis: '1' }), /[Aa]sk the requester/)),
            ],
            task: [() => PAGE, () => PAGE, () => PAGE, () => PAGE],
          },
          async ({ d, fronts, tasks, sessions }) => {
            await d.say('chat', 'pm-bob', '修翻页', true);
            await until('asks the requester', () => /需要你确认后才能继续。[\s\S]*50 条/.test(said(d, 'chat')));
            await sessions.idle();
            assert.equal(tasks().length, 4);
            assert.equal(fronts().length, 5);
          },
        );
      });

      it('the front desk reports the end of a task, and is told when a note was not saved; handing out a follow-up keeps the requester and their words; when the front desk fails, the service sends the result itself', () =>
        scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '查对账慢' })),
              async (r) => {
                assert.match(
                  r.prompt,
                  /<task_update>[\s\S]*查对账慢，查完就修[\s\S]*Status: 已完成\n⚠️ 笔记未能保存：暂时无法写入[^\n]*\nThe task's answer:\n没有索引\n<\/task_update>$/,
                );
                await use(r, 'start_task', { title: '修对账慢', note: '原因是没有索引' });
                return '原因是缺少索引，正在修。';
              },
              () => {
                throw new Error('the model disconnected');
              },
            ],
            task: [() => '没有索引', () => '已加索引'],
          },
          async ({ d, tasks, fronts, sessions, executor }) => {
            executor.wrote = [{ path: 'global/x.md', content: '经验' }];
            await d.say('chat', 'pm-bob', '查对账慢，查完就修', true);
            await until('the second one is done too', () => said(d, 'chat').includes('已加索引'));
            await sessions.idle();
            assert.equal(fronts().length, 3);
            assert.match(said(d, 'chat'), /原因是缺少索引，正在修/);
            assert.equal(tasks()[1]?.commander.name, 'pm-bob');
            assert.match(tasks()[1]?.prompt ?? '', /查对账慢，查完就修$/);
          },
          { book: offlineBook },
        ));

      it('waiting for approval: the front desk says who it waits for; after approval, the work carries on in a new message in the thread and the front desk reports the end; files it made appear in the main chat too', () => {
        let ask = () => {};
        return scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '修复翻页' })),
              (r) => {
                assert.match(
                  r.prompt,
                  /Status: 等待审批[\s\S]*没有 order-service 的写入权限[\s\S]*The approver was asked in private/,
                );
                return '改好了，推送需要 ops-carol 批准。';
              },
              () => '翻页修好了。',
            ],
            task: [
              () => {
                ask();
                return '代码已改好，等待批准后推送。';
              },
              () => '已推送',
            ],
          },
          async ({ d, executor, tasks, fronts, wantsWrite, sessions }) => {
            ask = () => void wantsWrite(executor.turns.length - 1);
            await d.say('chat', 'pm-bob', '修翻页', true);
            await until('says who it waits for', () => said(d, 'chat').includes('推送需要 ops-carol 批准'));
            await until('the line', () => said(d, 'chat').includes(' · 等待审批'));
            executor.files = [{ name: 'page.png', digest: '1', data: Buffer.from('png') }];
            const before = said(d, 'task1');
            await d.click({ dm: 'ops-carol' }, 'ops-carol', 'once');
            await until('reported the result', () => said(d, 'chat').includes('翻页修好了。'));
            await sessions.idle();
            assert.equal(tasks().length, 2);
            assert.equal(fronts().length, 3);
            assert.match(before, /代码已改好/);
            const after = said(d, 'task1');
            assert.match(after, /代码已改好[\s\S]*ops-carol 已批准本次写入[\s\S]*/);
            if (!('mock' in d)) return;
            const topic = d.brainTexts('task1').filter((x) => x.startsWith('{') && x.includes('"schema"'));
            assert.equal(topic.length, 3, 'the line, the one waiting for approval, and the one after it');
            assert.match(topic[1] ?? '', /代码已改好[\s\S]*等待 ops-carol 审批/, 'the one waiting for approval stays');
            assert.doesNotMatch(topic[1] ?? '', /已推送|th_button/);
            assert.match(topic[2] ?? '', /已推送/);
            const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
            for (const list of [mock.main('oc_team'), mock.thread(mock.opened[0] as string)])
              assert.equal(list.filter((m) => m.msg_type === 'image').length, 1);
          },
        );
      });

      it('stopping a task: the thread says who stopped it, its line in the main chat says stopped, and the front desk is not told about it', () =>
        scene(
          {
            front: [
              async (r) => void (await use(r, 'start_task', { title: '修复翻页' })),
              async (r) => {
                assert.equal(await use(r, 'stop_task', { task: 1 }), '已停止 #1。');
                return 'NO_REPLY';
              },
              async (r) => {
                assert.match(await use(r, 'stop_task', { task: 1 }), /已经结束/);
                return '翻页的任务之前已经停止了。';
              },
            ],
          },
          async ({ d, tasks, fronts, sessions }) => {
            await d.say('chat', 'pm-bob', '修翻页 sleep=20000', true);
            await until('the task starts', () => tasks().length === 1);
            await d.say('chat', 'qa-amy', '先停下', true);
            await until('stopped', () => said(d, 'task1').includes('由 qa-amy 停止'));
            await until('the line changed too', () => / · 已停止/.test(said(d, 'chat')));
            await d.say('chat', 'qa-amy', '停了吗', true);
            await until('answered', () => said(d, 'chat').includes('之前已经停止了'));
            await sessions.idle();
            assert.equal(fronts().length, 3);
          },
        ));

      it('when the front desk times out, the original words become a task and later messages are handled as usual', () =>
        scene(
          { front: [(r) => stopped(r).then(() => undefined)] },
          async ({ d, tasks, sessions }) => {
            await d.say('chat', 'pm-bob', '把所有接口都查一遍', true);
            await until('became a task', () => tasks().length === 1);
            await sessions.idle();
            assert.match(tasks()[0]?.prompt ?? '', /把所有接口都查一遍$/);
            assert.match(said(d, 'chat'), /已转为后台任务[\s\S]*答复 pm-bob/);
          },
          { frontLimitMs: 300 },
        ));

      it("speaking in a task's thread goes straight to the task, without the front desk and without telling it; quoting the task's line tells the front desk which task is meant", () =>
        scene(
          { front: [async (r) => void (await use(r, 'start_task', { title: '修复翻页' })), () => 'NO_REPLY'] },
          async ({ d, tasks, fronts, sessions }) => {
            await d.say('chat', 'pm-bob', '修翻页', true);
            await until('the front desk knows', () => fronts().length === 2);
            await sessions.idle();
            await d.say('task1', 'qa-amy', '标题改成英文', true);
            await until('went to the task', () => tasks().length === 2);
            await sessions.idle();
            assert.equal(tasks()[1]?.sessionKey, tasks()[0]?.sessionKey);
            assert.equal(fronts().length, 2);
            await d.quote('chat', 'pm-bob', '修复翻页', '这个再看看');
            await until('the front desk got it', () => fronts().length === 3);
            assert.match(fronts()[2]?.prompt ?? '', /\(Quotes task #1 "修复翻页"\)[\s\S]*这个再看看/);
          },
        ));

      it('a turn started in the thread and added to from the main chat is reported by the front desk too; after a service restart in the middle of reporting, it still does', () =>
        scene({}, async ({ d, executor, fronts, tasks, sessions, restart }) => {
          let stuck = true;
          executor.play = async (r) => {
            if (!isFront(r)) return r.prompt.includes('hear') ? undefined : '做完了';
            if (r.prompt.includes('<task_update>')) {
              if (!r.prompt.includes('答复 pm-bob')) return '第一件做完了。';
              if (stuck) await new Promise(() => {});
              return '补充的也做完了。';
            }
            if (tasks().length) await use(r, 'send_to_task', { task: 1 });
            else await use(r, 'start_task', { title: '修复翻页' });
            return '好。';
          };
          await d.say('chat', 'pm-bob', '修翻页', true);
          await until('finished the first one', () => said(d, 'chat').includes('第一件做完了。'));
          await sessions.idle();
          await d.say('task1', 'pm-bob', '再改一处 hear', true);
          await until('working', () => tasks().length === 2);
          await d.say('chat', 'pm-bob', '顺便改成 50', true);
          await until('the front desk is reporting', () => fronts().some((r) => r.prompt.includes('答复 pm-bob')));
          stuck = false;
          const again = restart();
          await again.recover();
          await until('said it', () => said(d, 'chat').includes('补充的也做完了。'));
          await again.idle();
        }));

      it('the front desk gets a new session after a day, and sees the earlier chat including its own answers', () =>
        scene({ front: [() => '起点多加了 1。', () => '在 list.go。'] }, async ({ d, db, fronts, sessions }) => {
          await d.say('chat', 'pm-bob', '翻页为什么少一条', true);
          await until('answered', () => said(d, 'chat').includes('起点多加了 1'));
          await sessions.idle();
          db.exec("UPDATE topics SET renewed_at = '2020-01-01T00:00:00.000Z'");
          await d.say('chat', 'pm-bob', '在哪个文件', true);
          await until('answered again', () => said(d, 'chat').includes('在 list.go'));
          const [a, b] = fronts() as [TurnRequest, TurnRequest];
          assert.notEqual(a.sessionKey, b.sessionKey);
          assert.equal(b.resume, undefined);
          assert.match(b.prompt, /\[pm-bob\] 翻页为什么少一条\n\[[^\]]+\] 起点多加了 1。/);
        }));

      it('after a service update, the front desk gets a new session with the new prompts and sees the earlier chat; a restart without an update keeps it (D-84)', () =>
        scene({ front: [() => '起点多加了 1。', () => '在 list.go。', () => '第 12 行。'] }, async (s) => {
          const { d, db, fronts, sessions, restart } = s;
          await d.say('chat', 'pm-bob', '翻页为什么少一条', true);
          await until('answered', () => said(d, 'chat').includes('起点多加了 1'));
          await sessions.idle();
          // What was said after the old process exited is handled by the new one.
          sessions.stop();
          const next = async (version: string | undefined, text: string, answer: string) => {
            await d.say('chat', 'pm-bob', text, true);
            await until('accepted', () => !!db.prepare('SELECT 1 FROM turns WHERE prompt = ?').get(text));
            const again = restart(version);
            await again.recover();
            await until('answered', () => said(d, 'chat').includes(answer));
            await again.idle();
          };
          await next(undefined, '在哪个文件', '在 list.go');
          await next('2', '第几行', '第 12 行');
          const [a, b, c] = fronts() as [TurnRequest, TurnRequest, TurnRequest];
          assert.equal(b.sessionKey, a.sessionKey);
          assert.ok(b.resume);
          assert.notEqual(c.sessionKey, a.sessionKey);
          assert.equal(c.resume, undefined);
          assert.match(c.prompt, /翻页为什么少一条\n\[[^\]]+\] 起点多加了 1。\n.*在哪个文件\n\[[^\]]+\] 在 list.go。/);
        }));

      it('queued messages say who they wait for; after a restart in the middle, the front desk carries on without handing out the same task twice', () =>
        scene({}, async ({ d, executor, fronts, tasks, restart }) => {
          let stuck = true;
          executor.play = async (r) => {
            if (!isFront(r)) return '做完了';
            if (r.prompt.includes('<message from="pm-bob"') && !r.prompt.includes('The service restarted')) {
              await use(r, 'start_task', { title: '修复翻页' });
              if (stuck) await new Promise(() => {});
            }
            return 'NO_REPLY';
          };
          await d.say('chat', 'pm-bob', '修翻页', true);
          await until('handed out', () => tasks().length === 1);
          await d.say('chat', 'qa-amy', '在吗', true);
          await until('says it is waiting', () =>
            said(d, 'chat').includes('正在处理 pm-bob 的消息，完成后自动处理这条'),
          );
          stuck = false;
          const again = restart();
          await again.recover();
          await again.idle();
          const resumed = fronts().find((r) => r.prompt.includes('The service restarted'));
          assert.match(resumed?.prompt ?? '', /do not start them again/);
          assert.match(resumed?.prompt ?? '', /<task id="1" title="修复翻页"/);
          assert.equal(tasks().length, 1);
        }));
    });
  }

  describe('D-69, D-74, tasks with images and files', { timeout: 60_000, concurrency: true }, () => {
    const PNG = Buffer.from('\x89PNG\r\n\x1a\n----', 'latin1');
    const begin = async () => {
      const t = await setup(feishuDriver);
      const { mock } = t.d as Awaited<ReturnType<typeof feishuDriver>>;
      let title = 0;
      t.executor.play = async (r) => {
        if (!isFront(r)) return r.prompt.includes('再看') ? '看过第二张' : '看过了';
        if (/<message [\s\S]*再看/.test(r.prompt)) await use(r, 'send_to_task', { task: 1 });
        else if (/<message [\s\S]*处理/.test(r.prompt)) await use(r, 'start_task', { title: `任务${++title}` });
        return 'NO_REPLY';
      };
      const say = (o: object) => mock.say({ chat: 'oc_team', user: 'ou_pm', text: '', topicless: true, ...o });
      const task = (n: number) => t.executor.turns.filter((r) => !isFront(r))[n]?.prompt ?? '';
      return { ...t, mock, say, task };
    };

    it('images follow the original words into the thread, before the progress card; the same when passing on', async () => {
      const { d, mock, say, task, sessions } = await begin();
      try {
        say({ text: '头像不好看，处理一下', mention: true, image: PNG });
        await until('done', () => said(d, 'task1').includes('看过了'));
        const topic = () => mock.thread(mock.opened[0] ?? '').filter((m) => m.sender.sender_type === 'app');
        assert.deepEqual(
          topic().map((m) => m.msg_type),
          ['interactive', 'post', 'image', 'interactive'],
          "the task's line, the original words, the image, the progress",
        );
        assert.match(said(d, 'task1'), /pm-bob 的原话[\s\S]*附件由任务读取：图片 1 张/);
        assert.deepEqual(mock.files.sent(topic()), [{ type: 'image', name: '', data: String(PNG) }]);
        assert.match(task(0), /Attachment: \S+图片\.png/);
        say({ text: '再看这张', mention: true, image: PNG });
        await until('carried on to the end', () => said(d, 'task1').includes('看过第二张'));
        await sessions.idle();
        assert.equal(mock.files.sent(topic()).length, 2);
      } finally {
        d.close();
      }
    });

    it('an image that cannot be fetched: not in the thread, the card says why and the task runs as usual; other files are only named', async () => {
      const { d, mock, say, sessions } = await begin();
      try {
        say({ text: '处理这张', mention: true, image: 234038 });
        await until('done', () => said(d, 'task1').includes('看过了'));
        assert.match(said(d, 'task1'), /附件“图片”未能获取：消息已设为保密/);
        say({ file: { name: '处理.txt', data: Buffer.from('x') }, private: true });
        await until('says what came along', () => said(d, 'task2').includes('附件由任务读取：处理.txt'));
        await sessions.idle();
        assert.equal(mock.files.sent(mock.messages).length, 0);
      } finally {
        d.close();
      }
    });

    it('images sent before the @ go along as long as they are in the chat given to the task, not just the latest 5 messages', async () => {
      const { d, say, task, sessions } = await begin();
      try {
        say({ image: PNG });
        for (let i = 1; i <= 8; i++) say({ text: `闲聊 ${i}` });
        say({ text: '处理一下上面那张图', mention: true });
        await until('done', () => said(d, 'task1').includes('看过了'));
        await sessions.idle();
        assert.match(task(0), /\[pm-bob\] \[图片\]\nAttachment: \S+图片\.png/);
      } finally {
        d.close();
      }
    });
  });

  describe('D-69, Feishu groups without threads', { timeout: 60_000, concurrency: true }, () => {
    it("the task's line is sent as usual, with the original words quoting it; speaking while quoting it is passed on by the front desk", async () => {
      const { d, executor, sessions } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      mock.noTopics.add('oc_team');
      executor.play = async (r) => {
        if (!isFront(r)) return r.prompt.includes('改成英文') ? '标题已改' : '已修复';
        if (r.prompt.includes('Quotes task #1')) await use(r, 'send_to_task', { task: 1 });
        else if (r.prompt.includes('<message')) await use(r, 'start_task', { title: '修复翻页' });
        return 'NO_REPLY';
      };
      try {
        await d.say('chat', 'pm-bob', '修翻页', true);
        await until('done', () => said(d, 'chat').includes('已修复'));
        const entry = mock.main('oc_team').find((m) => mock.cardOf(m).includes('[修复翻页]('));
        const words = mock.main('oc_team').find((m) => m.body.content.includes('pm-bob 的原话'));
        assert.equal(words?.parent_id, entry?.message_id);
        await d.quote('chat', 'pm-bob', '修复翻页', '标题改成英文');
        await until('carried on to the end', () => said(d, 'chat').includes('标题已改'));
        await sessions.idle();
        assert.equal(mock.opened.length, 0);
      } finally {
        d.close();
      }
    });
  });
});
