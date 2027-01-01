// D-129: the time zone in the settings. A name that Node accepts and the system does not would leave the service and the
// commands agents run hours apart without any error.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { it } from 'node:test';
import { parseSettings } from './settings.ts';
import { offsetOf, timezones } from './timezone.ts';

const ZONES = '/usr/share/zoneinfo';
const zoneIn = (timezone: unknown) =>
  parseSettings({ channel: 'terminal', model: { url: 'http://x', name: 'm' }, timezone }).timezone;

it('every time zone offered is known to Node and to the system', { skip: !existsSync(`${ZONES}/UTC`) }, () => {
  const all = timezones();
  assert.ok(all.length > 400 && all.includes('Asia/Shanghai') && all.includes('UTC'));
  assert.equal(new Set(all).size, all.length);
  for (const z of all) assert.match(offsetOf(z), /^UTC([+-]\d+(:\d+)?)?$/, z);
  assert.deepEqual(
    all.filter((z) => !existsSync(`${ZONES}/${z}`)),
    [],
  );
});

it('a name written by hand is corrected to how the system writes it, and anything else is refused', () => {
  assert.equal(zoneIn(undefined), undefined);
  assert.equal(zoneIn('asia/shanghai'), 'Asia/Shanghai');
  assert.equal(zoneIn('Asia/Calcutta'), 'Asia/Kolkata');
  assert.equal(zoneIn('Etc/GMT-8'), 'Etc/GMT-8');
  assert.equal(zoneIn('etc/gmt-8'), 'Etc/GMT-8');
  assert.equal(zoneIn('us/eastern'), 'America/New_York');
  // In TZ, "+08:00" is not eight hours ahead.
  for (const bad of ['+08:00', 'CST-8', 'Beijing', '', null, 8])
    assert.throws(() => zoneIn(bad), /timezone 必须是 IANA/);
});
