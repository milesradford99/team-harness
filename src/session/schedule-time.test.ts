// How the card words the time of a scheduled task (D-101): if it is wrong, the requester confirms a time that is not
// when it runs.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { hasWord, isOver, localZone, nextRun, whenText, whyBad } from './schedule-time.ts';

it('common schedules are put into words and others stay as they are; the time zone is written only when it differs', () => {
  const zone = localZone();
  const cron = (text: string) => whenText({ cron: text, zone });
  assert.equal(cron('0 9 * * *'), '每天 09:00');
  assert.equal(cron('30 9,18 * * 1-5'), '工作日 09:30、18:30');
  assert.equal(cron('0 9 * * 1,7'), '每周一、日 09:00');
  assert.equal(cron('0 9 1,15 * *'), '每月 1、15 日 09:00');
  assert.equal(cron('0 9 L * *'), '每月最后一天 09:00');
  assert.equal(cron('*/30 * * * *'), '每 30 分钟');
  assert.equal(cron('*/30 * * * 1-5'), '工作日 每 30 分钟');
  assert.equal(cron('0 * * * *'), '每小时');
  assert.equal(cron('0 */2 * * *'), '每 2 小时');
  for (const odd of ['0 */2 * * 1-5', '0 9-18 * * *', '0 9 1 6 *', '0 9 1 * 1'])
    assert.equal(cron(odd), `按 cron：${odd}`);
  assert.equal(whenText({ at: '2026-12-28 15:00', zone: 'Etc/GMT+12' }), '仅一次，2026-12-28 15:00（Etc/GMT+12）');
});

it('one that waits for messages has no next time and is never over; any one word is enough, in whatever case (D-135)', () => {
  const on = { from: { id: 'app:x', name: 'etfpulse' }, words: ['放量急涨', 'Failed'], max: 20 };
  const when = { on, zone: localZone() };
  assert.equal(whenText(when), '“etfpulse”发的消息含「放量急涨」或「Failed」时，每天最多 20 次');
  assert.deepEqual([nextRun(when, 0), isOver(when, 0), whyBad(when, 0)], [undefined, false, undefined]);
  assert.ok(isOver({ at: '2020-01-01 00:00', zone: 'UTC' }, Date.now()));
  assert.deepEqual(
    ['构建 failed', '紫金｜放量急涨', '放量'].map((text) => hasWord(on, text)),
    [true, true, false],
  );
});
