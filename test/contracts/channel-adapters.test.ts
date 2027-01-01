// Contract tests for INV-10: every chat adapter (terminal, Feishu) runs the same cases with the real session layer and
// permission tables and a fake executor.
// Covers the five items in channels.md: quick acknowledgement and queueing, removing duplicates, queueing by thread,
// resolving identity and approval callbacks; plus the context from D-51, feedback on card clicks and enabling a group.
// An adapter only reports who, where and what was clicked; the permission tables decide who can approve. APPROVER is
// the only admin, and adapters make no judgement themselves.
// The Feishu side uses a local mock (long connection and API on 127.0.0.1), with no real tenant and no sandbox.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { TurnRequest } from '../../src/contracts/index.ts';
import { APPROVER, drivers, feishuDriver, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`INV-10, channel contract: the ${name} adapter`, { timeout: 60_000, concurrency: true }, () => {
      it('an ordinary message starts no turn; an @ brings the ordinary messages since the last turn with their authors; the reply goes to the same thread; the instructions of the group end the system prompt, and a change is told once (D-128)', async () => {
        const { d, db, executor, sessions } = await setup(make);
        try {
          await d.say('bug-a', 'qa-amy', '订单列表翻到第二页少了一条', false);
          await d.say('bug-a', 'pm-bob', '这是什么原因？', true);
          await until('the first turn ends', () => executor.turns.length === 1 && !!executor.turns[0]?.end);
          await sessions.idle();
          const first = executor.turns[0] as TurnRequest;
          assert.equal(first.commander.name, 'pm-bob', 'identity: the requester is whoever sent the @');
          assert.match(first.prompt, /\[qa-amy\] 订单列表翻到第二页少了一条/);
          assert.match(first.prompt, /pm-bob's command: 这是什么原因？$/);
          assert.ok(
            d.brainTexts('bug-a').some((t) => t.includes('答复 pm-bob')),
            'the reply is in the same thread',
          );
          // The second turn brings only what is new since the first, without the bot's own messages.
          await d.say('bug-a', 'qa-amy', '第三页也少', false);
          await d.say('bug-a', 'pm-bob', '再看看', true);
          await until('the second turn ends', () => executor.turns.length === 2);
          await sessions.idle();
          const second = executor.turns[1] as TurnRequest;
          assert.match(second.prompt, /\[qa-amy\] 第三页也少/);
          assert.doesNotMatch(second.prompt, /第二页|答复/);
          const ask = async (place: string) => {
            const n = executor.turns.length;
            await d.say(place, 'pm-bob', '在吗', true);
            await until('the turn ends', () => !!executor.turns[n]?.end);
            await sessions.idle();
            const { prompt = '', supplement = '' } = executor.turns[n] ?? {};
            return { prompt, supplement };
          };
          const has = /<group_instructions>\n周五不发版\n<\/group_instructions>$/;
          d.supplement('周五不发版');
          const late = await ask('bug-a');
          assert.match(late.prompt, /have changed[\s\S]*周五不发版[\s\S]*在吗$/);
          assert.equal(late.supplement, '', 'the system prompt of a session stays as it was');
          for (const place of ['bug-b', 'chat']) {
            const fresh = await ask(place);
            assert.match(fresh.supplement, has, `a new session has it in the system prompt (${place})`);
            assert.doesNotMatch(fresh.prompt, /周五不发版/);
          }
          assert.equal((await ask('bug-a')).prompt, '在吗', 'unchanged: nothing is added');
          d.supplement('周四也不发版');
          const edited = await ask('bug-b');
          assert.match(edited.prompt, /have changed[\s\S]*周四也不发版/);
          assert.match(edited.supplement, has, 'the cache stays valid');
          const again = await ask('bug-b');
          assert.deepEqual([again.prompt, again.supplement], ['在吗', edited.supplement]);
          assert.equal((await ask('dm:pm-bob')).supplement, '', 'private chats have none');
          db.exec(
            "UPDATE topics SET supplement_json = json_set(supplement_json, '$.at', supplement_json ->> '$.at' - 7200000)",
          );
          const cold = await ask('bug-b');
          assert.match(cold.supplement, /周四也不发版/, 'the cache is gone, so the prompt is renewed');
          assert.equal(cold.prompt, '在吗');
          d.supplement('改为周三');
          db.exec('UPDATE topics SET claude_session_id = NULL');
          const anew = await ask('bug-b');
          assert.match(anew.supplement, /改为周三/, 'the session could not be resumed, so this is a new one');
          assert.doesNotMatch(anew.prompt, /have changed/);
          d.supplement('');
          assert.match((await ask('bug-b')).prompt, /were removed/);
          assert.equal((await ask('bug-b')).prompt, '在吗');
        } finally {
          d.close();
        }
      });

      it('a new @ during a turn queues behind it, and requesters are not mixed up; the callback returns at once', async () => {
        const { d, executor, sessions } = await setup(make);
        try {
          await d.say('q', 'pm-bob', '先查 sleep=1500', true);
          await until('the first turn starts', () => executor.turns.length === 1);
          await d.say('q', 'qa-amy', '再查', true);
          await until('both turns end', () => executor.turns.length === 2 && !!executor.turns[1]?.end, 15_000);
          await sessions.idle();
          const [a, b] = executor.turns as [TurnRequest & { end: number }, TurnRequest & { start: number }];
          assert.ok(b.start >= a.end, 'the second turn starts only after the first has ended');
          assert.deepEqual([a.commander.name, b.commander.name], ['pm-bob', 'qa-amy']);
        } finally {
          d.close();
        }
      });

      it('INV-10, approval: the thread only says who it waits for, and people who can approve click in a private chat; clicks from others do nothing; after approval it runs again for the same requester', async () => {
        const { d, executor, sessions, wantsWrite } = await setup(make);
        try {
          await d.say('card', 'pm-bob', '改一下推上去 sleep=600', true);
          await until('the turn starts', () => executor.turns.length === 1);
          assert.doesNotMatch(wantsWrite(0), /审批单/);
          await sessions.idle();
          const topic = d.brainTexts('card').join('\n');
          assert.match(topic, /没有 order-service 的写入权限，需由.*批准/);
          assert.doesNotMatch(
            topic,
            /acme\/order-service|审批单/,
            'no numbers or internal repository names in the thread',
          );
          assert.match(d.dm(APPROVER), /pm-bob 申请写入 order-service/);
          assert.match(await d.click({ dm: APPROVER }, 'pm-bob', 'once'), /未生效/);
          assert.equal(executor.turns.length, 1);
          assert.match(await d.click({ dm: APPROVER }, APPROVER, 'once'), /已批准，仅本次有效/);
          await until('started a new turn automatically', () => executor.turns.length === 2);
          await sessions.idle();
          assert.equal(executor.turns[1]?.commander.name, 'pm-bob');
          assert.match(executor.turns[1]?.prompt ?? '', /The access that was missing before has been approved/);
          assert.match(d.brainTexts('card').join('\n'), new RegExp(`${APPROVER} 已批准本次写入 order-service`));
          assert.match(
            d.dm(APPROVER),
            new RegExp(`已批准，仅本次有效。处理人：${APPROVER}`),
            'the card in the private chat is replaced by the result',
          );
        } finally {
          d.close();
        }
      });

      it('INV-04: a group that is not enabled runs no commands; once an admin enables it in a private chat, the earlier question is answered automatically', async () => {
        const { d, executor, sessions } = await setup(make, { opened: false });
        try {
          await d.say('new', 'pm-bob', '在吗', true);
          await until('says it is not enabled', () => d.brainTexts('new').some((t) => t.includes('群组尚未启用')));
          await sessions.idle();
          assert.equal(executor.turns.length, 0);
          assert.match(await d.click({ dm: APPROVER }, 'pm-bob', 'open'), /未生效/);
          assert.equal(executor.turns.length, 0);
          assert.match(await d.click({ dm: APPROVER }, APPROVER, 'open'), /已启用/);
          await until('carries on automatically', () => executor.turns.length === 1);
          await sessions.idle();
          assert.equal(executor.turns[0]?.commander.name, 'pm-bob');
          assert.match(d.brainTexts('new').join('\n'), /答复 pm-bob/);
        } finally {
          d.close();
        }
      });
    });
  }

  describe('INV-10, channel contract: Feishu long connection', { timeout: 60_000, concurrency: true }, () => {
    it("the @ is removed cleanly from a new thread (rich text) and a reply in a thread (plain text): /whoami is recognized, and commands do not contain the bot's name", async () => {
      const { d, executor, sessions } = await setup(feishuDriver);
      try {
        await d.say('who', 'pm-bob', '/whoami', true);
        await until('answered with the identity', () =>
          d.brainTexts('who').some((t) => t.includes('pm-bob（feishu:on_pm）')),
        );
        await d.say('who', 'qa-amy', '/whoami', true);
        await until('answers in the thread too', () =>
          d.brainTexts('who').some((t) => t.includes('qa-amy（feishu:on_qa）')),
        );
        await d.say('ask', 'pm-bob', '这是什么原因？', true);
        await until('the turn ends', () => !!executor.turns[0]?.end);
        await sessions.idle();
        assert.equal(executor.turns.length, 1, '/whoami is not taken for a question');
        assert.equal(executor.turns[0]?.prompt, '这是什么原因？');
      } finally {
        d.close();
      }
    });

    it('names: people missing from the member list use the name in the message; when neither works it says "user" and never shows an internal ID; the same goes for history', async () => {
      const { d, executor, sessions } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      const ask = async (user: string, text: string) => {
        const n = executor.turns.length;
        mock.say({ chat: 'oc_team', user, text: `先说明：${text}`, topicless: true });
        mock.say({ chat: 'oc_team', user, text, mention: true });
        await until('the turn ends', () => !!executor.turns[n]?.end);
        return executor.turns[n];
      };
      try {
        mock.people.set('ou_new', '新来的小林');
        assert.equal((await ask('ou_new', '名单里还没有我'))?.commander.name, '新来的小林');
        const unknown = await ask('ou_nobody', '谁也不认识我');
        assert.equal(unknown?.commander.name, '用户');
        assert.equal(unknown?.commander.id, 'on_nobody', 'permissions still go by ID');
        const main = await d.adapter.history({ space: 'oc_team', thread: '' }, undefined);
        assert.deepEqual(
          [...new Set(main.messages.filter((m) => !m.fromBrain).map((m) => m.sender.name))],
          ['新来的小林', '用户'],
        );
        // The member list fails (most likely no permission), and there are still names.
        mock.fail('GET /members', 'hang', 'hang', 'hang', 'hang');
        await sessions.idle();
      } finally {
        d.close();
      }
    });

    it('during a 4-second turn, events are still acknowledged within 3 seconds and not sent again; the same message sent twice counts once', async () => {
      const { d, executor, sessions } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      try {
        await d.say('slow', 'pm-bob', '慢慢查 sleep=4000', true);
        await until('the turn starts', () => executor.turns.length === 1);
        d.redeliverLast?.();
        await until('the turn ends', () => !!executor.turns[0]?.end, 15_000);
        await sessions.idle();
        assert.equal(executor.turns.length, 1, 'the same message sent again did not start another turn');
        assert.equal(mock.repushes, 0, 'nothing was sent again for lack of an acknowledgement within 3 seconds');
        assert.ok(
          Math.max(...mock.acks.map((a) => a.ms)) < 1000,
          `every acknowledgement is quick: ${mock.acks.map((a) => a.ms)}`,
        );
      } finally {
        d.close();
      }
    });

    it('receives messages as usual after reconnecting; does not answer an @ from another bot', async () => {
      const { d, executor } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      try {
        await d.say('c', 'pm-bob', '先说一句', true);
        await until('the turn ends', () => !!executor.turns[0]?.end);
        mock.dropAll();
        await until('the SDK reconnects', () => mock.connects >= 2 && mock.connections === 1, 15_000);
        await d.say('c', 'qa-amy', '重连后还在吗', true);
        await until('a message after reconnecting became a turn', () => executor.turns.length === 2);

        const { message } = mock.say({
          chat: 'oc_team',
          user: 'ou_other_bot',
          text: '帮我查一下',
          mention: true,
          bot: true,
        });
        await until("the bot's message is acknowledged too", () => !mock.unacked);
        await d.say('c', 'qa-amy', '接着说', true);
        await until("a person's message became a turn", () => executor.turns.length === 3);
        assert.equal(
          mock.thread(message.thread_id as string).length,
          1,
          'an @ from another bot gets no answer and starts no turn',
        );
      } finally {
        d.close();
      }
    });

    it('cards from other bots in the thread are read as the words on the card, not JSON; when Feishu gives no content, it says so', async () => {
      const { d, executor, sessions } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      try {
        await d.say('ci', 'qa-amy', '流水线又红了', false);
        const threadId = mock.messages.at(-1)?.thread_id as string;
        const post = (content: object) =>
          mock.say({
            chat: 'oc_team',
            user: 'cli_ci',
            text: '',
            threadId,
            bot: true,
            raw: { type: 'interactive', content },
          });
        const text = (content: string) => ({ tag: 'plain_text', content });
        const jump = { type: 'open_url', default_url: 'https://ci.corp/42' };
        const body = {
          elements: [
            { tag: 'markdown', content: '**order-service** 测试失败 3 项' },
            {
              tag: 'column_set',
              columns: [{ tag: 'column', elements: [{ tag: 'div', text: text('提交人 dev-dan') }] }],
            },
            { tag: 'table', columns: [{ name: 'n', display_name: '用例' }], rows: [{ n: '翻页' }] },
            { tag: 'button', text: text('查看日志'), behaviors: [jump] },
            { tag: 'button', text: text('重跑'), behaviors: [{ type: 'callback', value: {} }] },
          ],
        };
        post({ schema: '2.0', header: { title: text('流水线 #42') }, body });
        post({
          json_card: JSON.stringify({
            body: { tag: 'body', property: { elements: [{ tag: 'text', property: { content: '包了一层的' } }] } },
          }),
        });
        post({ title: '', elements: [[{ tag: 'text', text: '请升级至最新版本客户端，以查看内容' }]] });
        await d.say('ci', 'pm-bob', '怎么回事', true);
        await until('the turn ends', () => !!executor.turns[0]?.end);
        await sessions.idle();
        const prompt = executor.turns[0]?.prompt ?? '';
        const lines = [
          '流水线 #42',
          '\\*\\*order-service\\*\\* 测试失败 3 项',
          '提交人 dev-dan',
          '用例',
          '翻页',
          '查看日志（https://ci.corp/42）',
        ];
        assert.match(prompt, new RegExp(lines.join('\\n\\s*')));
        assert.match(prompt, /包了一层的/);
        assert.match(prompt, /飞书没有提供内容/);
        assert.doesNotMatch(prompt, /"tag"|json_card|schema|重跑|请升级/);
      } finally {
        d.close();
      }
    });

    it('a reply that hits a 500, hangs, or succeeds with a lost response is retried, and each message appears only once in the thread; an @ gets a reaction first', async () => {
      const { d, db, executor, sessions } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      try {
        // The first card in the thread hits three kinds of errors in a row and succeeds the fourth time.
        mock.fail('POST /reply', 'status500', 'hang', 'lostResponse');
        await d.say('r', 'pm-bob', '查一下', true);
        await until('the turn ends', () => !!executor.turns[0]?.end, 15_000);
        await sessions.idle();
        assert.equal(mock.faultsLeft, 0, 'all three kinds of errors really happened');
        const texts = d.brainTexts('r');
        assert.equal(texts.length, 1, `one card for one question: ${JSON.stringify(texts)}`);
        assert.match(texts[0] ?? '', /答复 pm-bob/);
        const card = mock.messages.find((m) => m.msg_type === 'interactive');
        const ref = String(db.prepare('SELECT ref FROM replies').get()?.ref);
        assert.equal(ref.split(':').at(-1), card?.message_id, 'the message was found, so quoting it still works');
        const at = mock.messages.find((m) => m.body.content.includes('查一下'));
        assert.deepEqual(mock.reactions, [[at?.message_id, 'OnIt']]);
      } finally {
        d.close();
      }
    });

    it('an @ sent while the service was offline runs as usual within 24 hours; one that has expired on arrival does not run and is answered with a request to send it again', async () => {
      const { d, executor, sessions } = await setup(feishuDriver);
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      try {
        const { message } = mock.say({
          chat: 'oc_team',
          user: 'ou_pm',
          text: '推一下 main',
          mention: true,
          ageMs: 30 * 3600_000,
        });
        await until('replied with an explanation', () =>
          mock.botTexts(message.thread_id as string).some((t) => t.includes('因此未执行')),
        );
        assert.match(mock.botTexts(message.thread_id as string)[0] ?? '', /发送于 30 小时前/);
        mock.say({ chat: 'oc_team', user: 'ou_pm', text: '停机时发的', mention: true, ageMs: 7 * 3600_000 });
        await until('what was sent while it was down runs as usual', () => executor.turns.length === 1);
        await d.say('fresh', 'pm-bob', '现在的命令', true);
        await until('new commands run as usual', () => executor.turns.length === 2);
        await sessions.idle();
        assert.equal(executor.turns[1]?.commander.name, 'pm-bob');
        assert.equal(executor.turns.length, 2, 'the expired command started no turn');
      } finally {
        d.close();
      }
    });

    it('a half-dead long connection (still open, no pong) is dropped and reconnected, and messages arrive as usual afterwards', async () => {
      const { d, executor } = await setup(() => feishuDriver({ pingIntervalSec: 2 }));
      const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
      try {
        mock.mute();
        await until(
          'the SDK notices the half-dead connection and reconnects',
          () => mock.connects >= 2 && mock.connections === 1,
          15_000,
        );
        await d.say('alive', 'pm-bob', '还在吗', true);
        await until('a message after reconnecting became a turn', () => executor.turns.length === 1);
      } finally {
        d.close();
      }
    });
  });
});
