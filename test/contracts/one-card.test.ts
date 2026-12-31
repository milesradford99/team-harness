// Contract tests for D-61: a question has only one card in its thread, where progress, approval, result and errors all
// appear; technical details stay out of the thread.
// Both channels run the same script; streaming and its fallback are specific to Feishu and tested separately. On the
// Feishu side the number of messages in the thread can be counted.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { APPROVER, type Driver, drivers, feishuDriver, removeDirs, setup, until } from '../support/channel-drivers.ts';
import type { MockFeishu } from '../support/mock-feishu.ts';

after(removeDirs);

/** Only Feishu can count them: the terminal prints a new line at every update. */
const messagesIn = (d: Driver, thread: string) => ('mock' in d ? d.brainTexts(thread).length : undefined);
const oneCard = (d: Driver, thread: string, why: string) => {
  const n = messagesIn(d, thread);
  if (n !== undefined) assert.equal(n, 1, `${why}: only one card in the thread`);
};
const said = (d: Driver, thread: string) => d.brainTexts(thread).join('\n');

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-61, one card for one question: ${name}`, { timeout: 60_000, concurrency: true }, () => {
      it('an error is one plain sentence; only the person who asked can retry (INV-03), on the same card', async () => {
        const { d, executor, sessions } = await setup(make);
        try {
          await d.say('e', 'pm-bob', '查一下 fail-once pr', true);
          await until('the turn ends', () => !!executor.turns[0]?.end);
          await sessions.idle();
          assert.match(said(d, 'e'), /模型服务无响应/);
          assert.doesNotMatch(said(d, 'e'), /ECONNRESET|\/tmp/, 'the technical reason goes only to the log');
          assert.match(await d.click('e', 'qa-amy', 'retry'), /仅 pm-bob 可以操作/);
          assert.equal(executor.turns.length, 1);
          await d.click('e', 'pm-bob', 'retry');
          await until('carries on', () => executor.turns.length === 2);
          await sessions.idle();
          assert.equal(executor.turns[1]?.commander.name, 'pm-bob');
          assert.match(executor.turns[1]?.prompt ?? '', /The original command:\n查一下 fail-once pr/);
          assert.match(said(d, 'e'), /查看 PR/);
          oneCard(d, 'e', '出错再试');
        } finally {
          d.close();
        }
      });

      it('cards saved by an old version lack a few fields, and their buttons still work after the upgrade', async () => {
        const { d, db, executor, sessions } = await setup(make);
        try {
          await d.say('old', 'pm-bob', '查一下 fail-once pr', true);
          await until('the turn ends', () => !!executor.turns[0]?.end);
          await sessions.idle();
          db.exec(
            `UPDATE replies SET view_json = json_remove(view_json, '$.earlier', '$.facts', '$.folds', '$.waits')`,
          );
          await d.click('old', 'pm-bob', 'retry');
          await until('carries on', () => executor.turns.length === 2);
          await sessions.idle();
          assert.match(said(d, 'old'), /查看 PR/);
        } finally {
          d.close();
        }
      });

      it('anyone can stop it, and the card says who did; a question queued behind has its own card and still runs', async () => {
        const { d, executor, sessions } = await setup(make);
        try {
          await d.say('s', 'pm-bob', '慢慢查 sleep=20000', true);
          await until('started', () => executor.turns.length === 1);
          await d.say('s', 'qa-amy', '另一个问题', true);
          await until('says it is queued', () => said(d, 's').includes('排队中'));
          // The latest card with a stop button is the queued one: never mind that question.
          await d.click('s', 'qa-amy', 'stop');
          await until('cancelled', () => said(d, 's').includes('由 qa-amy 停止'));
          assert.equal(executor.turns.length, 1, 'the cancelled one did not run');
          await d.say('s', 'qa-amy', '第三个问题', true);
          await until('the running one was not stopped yet', () => executor.turns[0]?.end === undefined);
          const running = executor.turns[0]?.turnId;
          assert.match(sessionsClick(sessions, `reply:${running}`, 'stop'), /正在停止/);
          await until('the ones behind carry on', () => executor.turns.length === 2);
          await sessions.idle();
          assert.equal(executor.turns[1]?.commander.name, 'qa-amy');
          assert.match(said(d, 's'), /由 APPROVER-X 停止/);
          assert.match(sessionsClick(sessions, `reply:${running}`, 'stop'), /已结束/);
        } finally {
          d.close();
        }
      });

      it('not approved: the same card says who refused, keeps what was already found, and no new turn starts', async () => {
        const { d, executor, sessions, wantsWrite } = await setup(make);
        try {
          await d.say('no', 'pm-bob', '改一下 sleep=500', true);
          await until('the turn starts', () => executor.turns.length === 1);
          wantsWrite(0);
          await sessions.idle();
          await d.click({ dm: APPROVER }, APPROVER, 'reject');
          await sessions.idle();
          assert.match(said(d, 'no'), new RegExp(`${APPROVER} 已拒绝，未写入 order-service`));
          assert.match(said(d, 'no'), /答复 pm-bob/);
          assert.equal(executor.turns.length, 1);
          oneCard(d, 'no', '审批没通过');
        } finally {
          d.close();
        }
      });

      it("INV-08: void after 7 days without approval: the card says so and the approver's buttons are gone; when the person who asked retries, a new request is made", async () => {
        const { d, db, executor, sessions, wantsWrite } = await setup(make);
        try {
          await d.say('late', 'pm-bob', '改一下 sleep=500', true);
          await until('the turn starts', () => executor.turns.length === 1);
          wantsWrite(0);
          await sessions.idle();
          await sessions.recover();
          assert.doesNotMatch(said(d, 'late'), /已作废/, 'not time yet');
          const late = 7.1 * 24 * 3600_000;
          db.exec(`UPDATE tickets SET created_at = created_at - ${late}`);
          db.exec(
            `UPDATE replies SET view_json = json_set(view_json, '$.waits[0].at', ${Math.round(Date.now() - late)})`,
          );
          await until('says it is void', () => said(d, 'late').includes('审批超过 7 天未处理，已作废'));
          await sessions.idle();
          assert.match(d.dm(APPROVER), /已作废，无需处理/);
          await d.click('late', 'pm-bob', 'retry');
          await until('does it again', () => executor.turns.length === 2);
          assert.match(wantsWrite(1), /已提交申请/, 'a new request');
          await sessions.idle();
          await d.click({ dm: APPROVER }, APPROVER, 'once');
          await until('runs again after approval', () => executor.turns.length === 3);
          oneCard(d, 'late', '过期后重新申请');
        } finally {
          sessions.stop();
          d.close();
        }
      });

      it('approved while running and then stopped: it does not carry on by itself; when the person who asked continues, the approval applies to that turn (INV-08)', async () => {
        const { d, executor, sessions, wantsWrite } = await setup(make);
        try {
          await d.say('st', 'pm-bob', '改一下 sleep=20000', true);
          await until('the turn starts', () => executor.turns.length === 1);
          wantsWrite(0);
          await until('the private message arrived', () => d.dm(APPROVER).includes('批准本次'));
          await d.click({ dm: APPROVER }, APPROVER, 'once');
          const reply = `reply:${executor.turns[0]?.turnId}`;
          assert.match(sessionsClick(sessions, reply, 'stop'), /正在停止/);
          await sessions.idle();
          assert.equal(executor.turns.length, 1, 'does not start moving by itself after being stopped');
          await d.click('st', 'pm-bob', 'retry');
          await until('carries on', () => executor.turns.length === 2);
          assert.match(executor.turns[1]?.prompt ?? '', /has been approved/);
          await sessions.idle();
          oneCard(d, 'st', '停了再接着做');
        } finally {
          d.close();
        }
      });

      it('an earlier question already waits for approval: the later one makes no new request and says on which card it will carry on', async () => {
        const { d, executor, sessions, wantsWrite } = await setup(make);
        try {
          for (const [i, text] of ['改一下 sleep=500', '改好了吗 sleep=500'].entries()) {
            await d.say('two', 'pm-bob', text, true);
            await until('the turn starts', () => executor.turns.length === i + 1);
            wantsWrite(i);
            await sessions.idle();
          }
          assert.equal(said(d, 'two').match(/此前的任务已提交申请，批准后将在原卡片中继续/g)?.length, 1);
          await d.click({ dm: APPROVER }, APPROVER, 'once');
          await sessions.idle();
          assert.equal(executor.turns.length, 3, 'runs again only once');
          const n = messagesIn(d, 'two');
          if (n !== undefined) assert.equal(n, 2, 'two questions, two cards');
        } finally {
          d.close();
        }
      });

      it('after a service restart it carries on by itself, ahead of others, for the same person on the same card (INV-03)', async () => {
        const { d, executor, restart } = await setup(make);
        try {
          await d.say('re', 'pm-bob', '改一下 stuck-once', true);
          await until('started', () => executor.turns.length === 1);
          await d.say('re', 'qa-amy', '另一个问题', true);
          await until('in the queue', () => said(d, 're').includes('排队中'));
          // After the card is sent, its ID still has to be saved to the database.
          await new Promise((r) => setTimeout(r, 300));
          const again = restart();
          await again.recover();
          await again.idle();
          assert.deepEqual(
            executor.turns.map((t) => t.commander.name),
            ['pm-bob', 'pm-bob', 'qa-amy'],
          );
          assert.match(
            executor.turns[1]?.prompt ?? '',
            /First check how far it got[\s\S]*The interrupted command:\n改一下 stuck-once/,
          );
          assert.doesNotMatch(
            executor.turns[1]?.prompt ?? '',
            /unrelated to this task/,
            'it was not a normal stop, so no conclusion is drawn for it',
          );
          assert.doesNotMatch(executor.turns[2]?.prompt ?? '', /service restarted/);
          assert.match(said(d, 're'), /服务重启过，已自动继续/);
          assert.match(said(d, 're'), /答复 pm-bob：第 2 轮/);
          const n = messagesIn(d, 're');
          if (n !== undefined) assert.equal(n, 2, 'two questions, two cards');
        } finally {
          d.close();
        }
      });

      it('the agent is killed first when the service stops (systemd kills them together): not a task failure, queued work does not start, and it carries on at the next start', async () => {
        const { d, executor, sessions, restart } = await setup(make);
        try {
          await d.say('down', 'pm-bob', '改一下 sleep=300 fail-once', true);
          await until('started', () => executor.turns.length === 1);
          await d.say('down', 'qa-amy', '另一个问题', true);
          sessions.stop();
          await sessions.idle();
          assert.equal(executor.turns.length, 1);
          assert.doesNotMatch(said(d, 'down'), /模型服务无响应/);
          const again = restart();
          await again.recover();
          await again.idle();
          assert.equal(executor.turns.length, 3);
          assert.match(
            executor.turns[1]?.prompt ?? '',
            /The service restarted[^\n]*unrelated to this task[^\n]*Commands that were running have stopped/,
          );
          assert.match(said(d, 'down'), /答复 pm-bob：第 2 轮/);
        } finally {
          d.close();
        }
      });

      it('interrupted again while carrying on: no more automatic continuing; the requester is notified, and only they can retry', async () => {
        const { d, executor, restart } = await setup(make, { remindAfterMs: 0 });
        try {
          await d.say('re2', 'pm-bob', '改一下 stuck', true);
          await until('started', () => executor.turns.length === 1);
          await restart().recover();
          await until('carries on by itself', () => executor.turns.length === 2);
          const last = restart();
          await last.recover();
          await last.idle();
          assert.equal(executor.turns.length, 2, 'automatic only once');
          assert.match(said(d, 're2'), /服务再次重启，任务中断/);
          const who = name === '飞书' ? 'on_pm' : '@pm-bob';
          assert.equal(d.brainTexts('re2').filter((t) => t.startsWith(who)).length, 1, 'notifies the requester');
          const card = `reply:${executor.turns[0]?.turnId}`;
          assert.match(sessionsClick(last, card, 'retry'), /仅 pm-bob 可以操作/);
        } finally {
          d.close();
        }
      });

      it('another normal restart while carrying on is not an interruption, and it carries on every time (D-89)', async () => {
        const { d, executor, sessions, restart } = await setup(make);
        try {
          await d.say('re3', 'pm-bob', '改一下 stuck', true);
          await until('started', () => executor.turns.length === 1);
          sessions.stop();
          for (const n of [2, 3]) {
            const next = restart();
            await next.recover();
            await until(`time ${n}`, () => executor.turns.length === n);
            next.stop();
          }
          await restart().recover();
          await until('still carries on', () => executor.turns.length === 4);
          assert.doesNotMatch(said(d, 're3'), /再次重启/);
        } finally {
          d.close();
        }
      });

      it('interrupted while running again after approval: carries on with the original work, but a "just once" approval does not come along and must be requested again (INV-08)', async () => {
        const { d, executor, sessions, wantsWrite, restart } = await setup(make);
        try {
          await d.say('ap', 'pm-bob', '改一下 sleep=500', true);
          await until('the turn starts', () => executor.turns.length === 1);
          wantsWrite(0);
          await sessions.idle();
          executor.hang = true;
          await d.click({ dm: APPROVER }, APPROVER, 'once');
          await until('runs again', () => executor.turns.length === 2);
          executor.hang = false;
          const again = restart();
          await again.recover();
          await until('carries on', () => executor.turns.length === 3);
          assert.match(executor.turns[2]?.prompt ?? '', /The interrupted command:\n改一下 sleep=500/);
          assert.match(wantsWrite(2), /已提交申请/);
          await again.idle();
        } finally {
          d.close();
        }
      });

      it('does not carry on by itself after more than 24 hours of downtime, and waits for the requester', async () => {
        const { d, db, executor, restart } = await setup(make);
        try {
          await d.say('old', 'pm-bob', '改一下 stuck', true);
          await until('started', () => executor.turns.length === 1);
          db.exec(`UPDATE turns SET created_at = '2020-01-01T00:00:00.000Z'`);
          const again = restart();
          await again.recover();
          await again.idle();
          assert.equal(executor.turns.length, 1);
          assert.match(said(d, 'old'), /已超过 24 小时，未自动继续/);
        } finally {
          d.close();
        }
      });

      it('more steps than the limit: shows only the latest 8 with the number of earlier ones, each with its start time', async () => {
        const { d, executor, sessions } = await setup(make);
        try {
          await d.say('long', 'pm-bob', '查一下 many', true);
          await until('finished', () => !!executor.turns[0]?.end);
          await sessions.idle();
          const text = d.printed?.() ?? said(d, 'long');
          assert.match(text, /… 前面还有 4 步/);
          assert.match(text, /[✓●] (?:\d{2}-\d{2} )?\d{2}:\d{2} 第 12 步/);
          assert.match(text, /[✓●] (?:\d{2}-\d{2} )?\d{2}:\d{2} 第 5 步/);
          assert.doesNotMatch(text, /第 1 步/);
          assert.match(text, /执行过程（12 步，用时 \d+ 秒/);
        } finally {
          d.close();
        }
      });

      it('a long one ends with an @ to the person who asked; a quick one does not', async () => {
        const slow = await setup(make, { remindAfterMs: 0 });
        try {
          await slow.d.say('r', 'pm-bob', '查一下', true);
          await until('finished', () => !!slow.executor.turns[0]?.end);
          await slow.sessions.idle();
          const who = name === '飞书' ? 'on_pm' : '@pm-bob';
          assert.equal(slow.d.brainTexts('r').filter((t) => t.startsWith(who)).length, 1);
          if (name === '飞书') assert.equal(slow.d.brainTexts('r').length, 2, 'one card and one reminder');
        } finally {
          slow.d.close();
        }
      });
    });
  }

  /** Hands the click straight to the session layer, to click a card that is not the latest. */
  function sessionsClick(
    sessions: Awaited<ReturnType<typeof setup>>['sessions'],
    card: string,
    button: string,
  ): string {
    const by = { channel: 'x', id: 'x', name: 'APPROVER-X' };
    return sessions.handlers.click({ id: `c-${Math.random()}`, thread: undefined, card, button, by }).text;
  }

  describe('D-61, Feishu cards', { timeout: 60_000, concurrency: true }, () => {
    type Feishu = Driver & { mock: MockFeishu };
    const withFeishu = async (
      o: { stream?: boolean },
      f: (t: Awaited<ReturnType<typeof setup>> & { d: Feishu }) => Promise<void>,
    ) => {
      const t = await setup(() => feishuDriver(o));
      try {
        await f(t as typeof t & { d: Feishu });
      } finally {
        t.d.close();
      }
    };
    const ask = async (t: Awaited<ReturnType<typeof setup>>, text: string) => {
      await t.d.say('q', 'pm-bob', text, true);
      await until('finished', () => !!t.executor.turns.at(-1)?.end, 15_000);
      await t.sessions.idle();
    };

    it('streaming: steps first, then the answer grows in one element; at the end, streaming is turned off and the progress is folded', () =>
      withFeishu({}, async (t) => {
        await ask(t, 'steps sleep=1500');
        const [card] = [...t.d.mock.cards.values()];
        assert.ok(card);
        assert.equal(t.d.brainTexts('q').length, 1);
        assert.ok(
          card.log.some((x) => /^翻页时少了/.test(x)),
          `only the answer was written: ${card.log.length} updates`,
        );
        assert.ok(
          card.log.some(
            (x) => /● (?:\d{2}-\d{2} )?\d{2}:\d{2} 看分页的写法/.test(x) && x.includes('"streaming_mode":true'),
          ),
        );
        assert.equal(card.streaming, false);
        assert.match(card.json, /"collapsible_panel".*执行过程（2 步，用时/);
        assert.ok(card.log.length <= 6, `rate limit: ${card.log.length} updates`);
      }));

    it('without the streaming permission: falls back to updating an ordinary card as a whole, still one message with a result', () =>
      withFeishu({}, async (t) => {
        t.d.mock.noCardkit = true;
        await ask(t, 'steps');
        assert.equal(t.d.mock.cards.size, 0);
        const [text, ...more] = t.d.brainTexts('q');
        assert.deepEqual(more, []);
        assert.match(text ?? '', /答复 pm-bob/);
        assert.ok(t.d.mock.apiCalls.some((c) => c.startsWith('PATCH ')));
      }));

    it('streaming turned off in the configuration: updates only when a step changes or the result is in, with no half-written answers', () =>
      withFeishu({ stream: false }, async (t) => {
        await ask(t, 'steps');
        const updates = t.d.mock.apiCalls.filter((c) => c.startsWith('PATCH ')).length;
        assert.ok(updates <= 2, `${updates} updates`);
        assert.match(said(t.d, 'q'), /答复 pm-bob/);
      }));

    it('nobody who can approve can be reached privately: the button goes back to the card in the thread with an @ to them, and clicking there works the same', () =>
      withFeishu({}, async (t) => {
        t.d.mock.unreachable.add('ou_carol');
        await t.d.say('q', 'pm-bob', '改一下 sleep=500', true);
        await until('started', () => t.executor.turns.length === 1);
        t.wantsWrite(0);
        await t.sessions.idle();
        assert.match(said(t.d, 'q'), /on_carol 需要你处理/);
        const card = t.d.mock
          .thread(t.d.mock.messages[0]?.thread_id as string)
          .find((m) => m.msg_type === 'interactive');
        const button = /"th_button":"(ask\|\w+\|once)"/.exec(t.d.mock.cardOf(card as never))?.[1] as string;
        assert.match(await t.d.click('q', 'pm-bob', button), /未生效/);
        assert.match(await t.d.click('q', APPROVER, button), /已批准/);
        await until('runs again automatically', () => t.executor.turns.length === 2);
        await t.sessions.idle();
        assert.doesNotMatch(t.d.mock.cardOf(card as never), /ask\|/, 'no buttons once handled');
      }));

    it('after a restart the brain keeps updating the same card instead of sending another', () =>
      withFeishu({}, async (t) => {
        await t.d.say('q', 'pm-bob', '慢慢查 stuck-once', true);
        await until('started', () => t.executor.turns.length === 1 && t.d.brainTexts('q').length === 1);
        // After Feishu receives the card, its ID still has to be saved to the database.
        await new Promise((r) => setTimeout(r, 300));
        const again = t.restart();
        await again.recover();
        await again.idle();
        assert.equal(t.d.brainTexts('q').length, 1);
        assert.match(said(t.d, 'q'), /服务重启过，已自动继续/);
        assert.match(said(t.d, 'q'), /答复 pm-bob：第 2 轮/);
      }));
  });
});
