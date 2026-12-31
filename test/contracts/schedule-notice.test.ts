// D-101: reminders for a scheduled task that runs for a long time. Each channel runs the same script, with an hour
// shortened to tens of milliseconds.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { APPROVER, drivers, removeDirs, until } from '../support/channel-drivers.ts';
import { DAILY, type FeishuDriver, pause, said, sceneOn } from '../support/schedule-scene.ts';

after(removeDirs);

for (const [name, make] of drivers) {
  describe(`D-101, a scheduled task that runs for a long time: ${name}`, { concurrency: true }, () => {
    const scene = sceneOn(make);

    it('a turn nobody watches has no time limit; an admin gets a private reminder every full hour, and none after it ends', () => {
      let finish!: (text: string) => void;
      return scene(
        [() => new Promise<string>((r) => (finish = r))],
        async (t) => {
          const { d } = t;
          const notices = () =>
            'mock' in d
              ? (d as FeishuDriver).mock
                  .dm('ou_carol')
                  .map((m) => (d as FeishuDriver).mock.cardOf(m))
                  .filter((c) => c.includes('已运行'))
              : t
                  .printed()
                  .split('\n')
                  .filter((l) => l.startsWith(`[私聊 ${APPROVER}]`) && l.includes('已运行'));
          await t.draft('chat', 'pm-bob', DAILY);
          await d.click('chat', 'pm-bob', 'try');
          await until('got the second reminder', () => notices().length >= 2);
          const seen = notices();
          assert.match(seen[0] ?? '', /已运行 1 小时/);
          assert.match(seen[1] ?? '', /已运行 2 小时/);
          const turnId = t.store.runs(1)[0]?.turnId;
          assert.ok(turnId !== undefined);
          assert.ok(
            'mock' in d
              ? (seen[0] ?? '').includes('"th_button":"stop"')
              : t.printed().includes(`/click reply:${turnId} stop`),
            'the reminder card has a stop button',
          );
          assert.doesNotMatch(
            d.dm('pm-bob'),
            /已运行/,
            'the person who set it up is not an admin and gets no reminder',
          );
          assert.equal(t.store.runs(1)[0]?.state, 'running', 'does not stop by itself');
          finish('跑完了。');
          await until('ends normally', () => t.store.runs(1)[0]?.state === 'done');
          await t.sessions.idle();
          const count = notices().length;
          await pause(1200);
          assert.equal(notices().length, count, 'no reminders after it ends');
        },
        // Too short, and on a busy machine the first reminder would already say 2 hours.
        { runNoticeMs: 1000 },
      );
    });

    it('with news only and no thread yet, the reminder card can still stop the turn, and no reminders follow', () =>
      scene(
        [],
        async (t) => {
          const { d } = t;
          const notices = () =>
            'mock' in d
              ? (d as FeishuDriver).mock
                  .dm('ou_carol')
                  .map((m) => (d as FeishuDriver).mock.cardOf(m))
                  .filter((c) => c.includes('已运行'))
              : t
                  .printed()
                  .split('\n')
                  .filter((l) => l.startsWith(`[私聊 ${APPROVER}]`) && l.includes('已运行'));
          const dmText = () =>
            'mock' in d
              ? (d as FeishuDriver).mock
                  .dm('ou_carol')
                  .map((m) => (d as FeishuDriver).mock.cardOf(m))
                  .join('\n')
              : t
                  .printed()
                  .split('\n')
                  .filter((l) => l.startsWith(`[私聊 ${APPROVER}]`))
                  .join('\n');
          await t.draft('chat', 'pm-bob', { ...DAILY, what: '慢慢做 sleep=20000', report: 'news' });
          t.executor.play = undefined;
          await d.click('chat', 'pm-bob', 'try');
          await until('got the reminder', () => notices().length >= 1);
          const turnId = t.store.runs(1)[0]?.turnId;
          assert.ok(turnId !== undefined);
          assert.match(dmText(), /已运行 1 小时/);
          assert.match(dmText(), /点击下方“停止”按钮/);
          assert.ok(
            'mock' in d ? dmText().includes('"th_button":"stop"') : dmText().includes(`/click reply:${turnId} stop`),
            'the reminder card has a stop button',
          );
          assert.equal(said(d, 'task1'), '', 'no thread yet');
          assert.doesNotMatch(
            d.dm('pm-bob'),
            /已运行/,
            'the person who set it up is not an admin and gets no reminder',
          );
          assert.match(await d.click({ dm: APPROVER }, APPROVER, 'stop'), /正在停止/);
          await until('came to a stop', () => t.store.runs(1)[0]?.state === 'stopped');
          await t.sessions.idle();
          assert.match(said(d, 'task1'), /由 ops-carol 停止/);
          const count = notices().length;
          await pause(1200);
          assert.equal(notices().length, count, 'no reminders after stopping');
        },
        // Too short, and on a busy machine the first reminder would already say 2 hours.
        { runNoticeMs: 1000 },
      ));

    it('without any admin, the person who set it up is reminded', () =>
      scene(
        [],
        async (t) => {
          const { d, grants } = t;
          grants.setAdmin('terminal:ops-carol', false);
          grants.setAdmin('feishu:on_carol', false);
          await t.draft('chat', 'pm-bob', { ...DAILY, what: '慢慢做 sleep=20000' });
          t.executor.play = undefined;
          await d.click('chat', 'pm-bob', 'try');
          await until('the person who set it up gets the reminder', () => /已运行 \d+ 小时/.test(d.dm('pm-bob')));
          assert.match(d.dm('pm-bob'), /已运行 \d+ 小时/);
          assert.match(await d.click({ dm: 'pm-bob' }, 'pm-bob', 'stop'), /正在停止/);
          await until('came to a stop', () => t.store.runs(1)[0]?.state === 'stopped');
        },
        { runNoticeMs: 80 },
      ));
  });
}
