// D-129: going back to the time zone of the machine, also in an admin console that took over from another process after a
// change of version or language: that one starts with the chosen zone already in TZ.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';

const ZONE = JSON.stringify(new URL('./zone.ts', import.meta.url).href);
const PROGRAM = `const { spawnSync } = await import('node:child_process');
const { machineZone, useZone } = await import(${ZONE});
const hour = () => new Date(0).getHours();
const seen = [machineZone];
if (process.argv[1] !== 'next') {
  useZone('Asia/Tokyo');
  seen.push(hour());
  const next = ['--input-type=module', '-e', process.env.PROGRAM, 'next'];
  seen.push(...JSON.parse(spawnSync(process.execPath, next, { encoding: 'utf8' }).stdout));
}
useZone(undefined);
seen.push(hour());
console.log(JSON.stringify(seen));`;

it('follows the machine again once no zone is chosen, before and after handing over to another process', () => {
  const env = { PATH: process.env.PATH, TZ: 'Asia/Dubai', PROGRAM };
  const ran = spawnSync(process.execPath, ['--input-type=module', '-e', PROGRAM], { encoding: 'utf8', env });
  assert.deepEqual(JSON.parse(ran.stdout), ['Asia/Dubai', 9, 'Asia/Dubai', 4, 4], ran.stderr);
});
