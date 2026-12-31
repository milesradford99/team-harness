import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { paceOf, windowRow } from './plan-view.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('current time mark on plan usage', () => {
  it('works out the mark and the elapsed time from the time left in the period', () => {
    const now = Date.UTC(2026, 11, 27, 6, 0, 0);
    // 5-hour period with 2 h 43 min left -> 2 h 17 min elapsed (45.7%)
    const five = paceOf('5h', now + 2 * HOUR + 43 * MIN, now);
    assert.deepEqual(five, { pos: 45.7, pct: 46, passed: '已过 2 小时 17 分 / 5 小时' });

    // Weekly period with 5 days 12 h left -> 1 day 12 h elapsed (day 2, 21.4%)
    const week = paceOf('week', now + 5.5 * DAY, now);
    assert.deepEqual(week, { pos: 21.4, pct: 21, passed: '第 2 天 / 7 天' });

    // No mark without a reset time, after it has passed, or when it is longer than the period
    assert.equal(paceOf('5h', undefined, now), undefined);
    assert.equal(paceOf('5h', now - 1000, now), undefined);
    assert.equal(paceOf('5h', now + 6 * HOUR, now), undefined);
  });

  it('draws the mark on the bar and says in the tooltip whether usage is above or below average', () => {
    const now = Date.UTC(2026, 11, 27, 6, 0, 0);
    // 60% elapsed (3 h of 5 h), 83% used -> above average
    const ahead = windowRow({ span: '5h', used: 0.83, resetsAt: now + 2 * HOUR }, now).text;
    assert.match(ahead, /<b style="left:60%"><\/b>/);
    assert.match(ahead, /title="当前刻度 60%（已过 3 小时 \/ 5 小时），超出平均用量"/);

    // 60% elapsed, 38% used -> below average
    const behind = windowRow({ span: '5h', used: 0.38, resetsAt: now + 2 * HOUR }, now).text;
    assert.match(behind, /<b style="left:60%"><\/b>/);
    assert.match(behind, /title="当前刻度 60%（已过 3 小时 \/ 5 小时），低于平均用量"/);

    // No mark without a reset time
    const plain = windowRow({ span: 'week', used: 0 }, now).text;
    assert.doesNotMatch(plain, /<b style="left:/);
  });
});
