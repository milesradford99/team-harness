// Links on Feishu cards and cards with only a title: thread links go to the latest message, and the task page opens
// inside Feishu.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Card, TurnRequest } from '../../src/contracts/index.ts';
import { feishuDriver, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

const MAIN = { space: 'oc_team', thread: '' };
const card = (more: Partial<Card> = {}): Card => ({
  ...{ id: 'x:1', tone: 'done', title: '修复订单翻页', lines: [], panels: [], buttons: [] },
  ...more,
});
const position = (json: string) => /thread_position=(-?\d+)/.exec(json)?.[1];

describe('links on Feishu cards', { timeout: 60_000 }, () => {
  const scene = async (f: (d: Awaited<ReturnType<typeof feishuDriver>>) => Promise<void>) => {
    const d = await feishuDriver();
    await d.adapter.start({ message: () => {}, posted: () => {}, click: () => ({ ok: true, text: '' }) });
    try {
      await f(d);
    } finally {
      d.close();
    }
  };
  /** A thread with n replies. */
  const topic = async (d: Awaited<ReturnType<typeof feishuDriver>>, n: number) => {
    await d.say('长话题', 'pm-bob', '开头', false);
    for (let i = 0; i < n; i++) await d.say('长话题', 'pm-bob', `第 ${i} 条`, false);
    await until('every bot received it', () => !d.mock.unacked);
    return { space: 'oc_team', thread: d.mock.messages.at(-1)?.thread_id as string };
  };
  const shown = (d: Awaited<ReturnType<typeof feishuDriver>>) => d.brainTexts('chat').at(-1) ?? '';

  it(`the task name and "View thread" go to the latest message; after new messages, the card's next update catches up`, () =>
    scene(async (d) => {
      const about = await topic(d, 60);
      const task = card({ chat: true, task: '修复订单翻页', about });
      const ref = await d.adapter.show(MAIN, task);
      assert.equal(position(shown(d)), '59');
      await d.adapter.send(about, '机器人又说了一句');
      await d.adapter.show(MAIN, task, ref);
      assert.equal(position(shown(d)), '60', "the bot's own messages count too");
      assert.equal(position(d.adapter.link(about) ?? ''), '60', 'links on the task page use the same position');
      await d.adapter.show(MAIN, card({ about }));
      assert.match(shown(d), /查看话题/);
      assert.equal(position(shown(d)), '60');
    }));

  it('when the position cannot be looked up, the card is still sent with the last known position, or the top without one', () =>
    scene(async (d) => {
      const about = await topic(d, 3);
      d.mock.fail('GET /messages', 'status500');
      const ref = await d.adapter.show(MAIN, card({ about }));
      assert.equal(position(shown(d)), '-1');
      await d.adapter.send(about, '一');
      await d.adapter.show(MAIN, card({ about }), ref);
      assert.equal(position(shown(d)), '3');
      await d.adapter.send(about, '二');
      d.mock.fail('GET /messages', 'hang');
      await d.adapter.show(MAIN, card({ about }), ref);
      assert.equal(position(shown(d)), '3');
      assert.equal(d.mock.faultsLeft, 0);
    }));

  it('after the task is done, its line in the main chat goes to the last answer in the thread', async () => {
    const { d, executor, sessions } = await setup(feishuDriver);
    const { mock } = d as Awaited<ReturnType<typeof feishuDriver>>;
    executor.play = async (r: TurnRequest) => {
      if (!r.readTools) {
        // A real task does not finish in an instant: wait until its card is in the thread and the bot has the receipt.
        await until("the task's card", () => d.brainTexts('dm:pm-bob/task1').length > 1);
        await new Promise((done) => setTimeout(done, 200));
        return '修好了';
      }
      if (/Status: 已完成/.test(r.prompt)) return 'NO_REPLY';
      await r.tools?.find((t) => t.name === 'start_task')?.call({ title: '修复订单翻页' } as never);
      return '正在修。';
    };
    try {
      await d.say('dm:pm-bob', 'pm-bob', '修一下翻页', true);
      const row = () => d.brainTexts('dm:pm-bob').find((x) => x.includes('修复订单翻页') && x.includes(' · ')) ?? '';
      await until('done', () => row().includes('已完成'));
      await sessions.idle();
      const all = mock.thread(mock.opened[0] as string);
      const answer = all.findLastIndex((m) => m.msg_type === 'interactive' && mock.cardOf(m).includes('修好了'));
      assert.ok(answer > 0);
      assert.equal(position(row()), String(answer - 1));
    } finally {
      d.close();
    }
  });

  it('links meant for the chat app are opened by Feishu itself, with the sign-in key after # intact; other links do not change', () =>
    scene(async (d) => {
      const url = 'http://10.0.0.8:8790/#0a1b2c';
      await d.adapter.show(MAIN, card({ link: { label: '打开任务页', url, inside: true } }));
      const opened = new URL(/"default_url":"([^"]+)"/.exec(shown(d))?.[1] as string);
      assert.equal(opened.origin + opened.pathname, 'https://applink.feishu.cn/client/web_url/open');
      assert.deepEqual(
        [...opened.searchParams],
        [
          ['mode', 'appCenter'],
          ['url', url],
        ],
      );
      assert.equal(opened.hash, '');
      await d.adapter.show(MAIN, card({ link: { label: '查看 PR', url: 'https://forge.test/pull/7' } }));
      assert.match(shown(d), /"default_url":"https:\/\/forge\.test\/pull\/7"/);
    }));

  it('a card with only a title has no empty body', () =>
    scene(async (d) => {
      await d.adapter.show(MAIN, card());
      assert.ok(!('body' in JSON.parse(shown(d))));
      await d.adapter.show(MAIN, card({ lines: ['一行'] }));
      assert.equal(JSON.parse(shown(d)).body.elements.length, 1);
    }));
});
