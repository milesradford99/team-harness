// D-129: the task page writes times in the zone of the service and not in that of the phone, and "tomorrow morning" means
// the morning there.
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { laterChoices } from './sheet.ts';
import { clockOf, daysFrom, useZone, when } from './text.ts';

afterEach(() => useZone(undefined));
const at = (iso: string) => Date.parse(iso);
const choices = (now: string) =>
  laterChoices(at(now)).map(([, more, until]) => [more, until && new Date(until).toJSON()]);

it('clock and day go by the zone of the service', () => {
  const [now, earlier] = [at('2026-12-31T16:30:00Z'), at('2026-12-31T15:30:00Z')];
  useZone('Asia/Shanghai');
  assert.deepEqual([clockOf(now), when(earlier, now), daysFrom(earlier, now)], ['0:30', '昨天 23:30', -1]);
  useZone('America/New_York');
  assert.deepEqual([clockOf(now), when(earlier, now), daysFrom(earlier, now)], ['11:30', '今天 10:30', 0]);
  assert.equal(when(at('2026-12-20T02:00:00Z'), now), '12月19日 21:00');
});

it('"tonight" and "tomorrow morning" are meant there, also across a change to daylight saving time', () => {
  useZone('Asia/Shanghai');
  assert.deepEqual(choices('2026-12-31T04:00:00Z'), [
    ['13:00', '2026-12-31T05:00:00.000Z'],
    ['20:00', '2026-12-31T12:00:00.000Z'],
    ['9:00', '2027-01-01T01:00:00.000Z'],
    ['', 0],
  ]);
  useZone('America/Los_Angeles');
  // The clocks there go forward in the night of 14 March 2027.
  assert.deepEqual(choices('2027-03-14T03:00:00Z').at(-2), ['9:00', '2027-03-14T16:00:00.000Z']);
});

it('a browser that does not know the zone goes on with its own', () => {
  const own = clockOf(0);
  useZone('Mars/Olympus');
  assert.equal(clockOf(0), own);
});
