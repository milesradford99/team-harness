// When the backup and restore commands refuse (D-120). The full drill of backup, restore and carrying on is in
// test/scenarios/backup.test.ts.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { Lab } from '../../test/support/lab.ts';
import { pack } from '../config/index.ts';
import { backup, restore } from './backup.ts';
import { openState } from './state.ts';

const lab = new Lab([], { inMemory: true });
after(() => lab.close());

it('backup refuses a missing directory instead of creating it; restore accepts only backup files, never overwrites existing data and leaves nothing behind when it fails', async () => {
  const from = lab.dir('f-');
  const state = openState(lab.dir('b-'));
  await assert.rejects(backup(state, join(from, 'x')), /不存在/);
  assert.ok(!existsSync(join(from, 'x')));
  state.db.close();

  const dir = join(lab.dir('r-'), 'd');
  writeFileSync(join(from, 'a'), '1');
  await assert.rejects(restore(dir, join(from, 'a')), /tar/);
  await pack(join(from, 'other'), [[from, ['a']]]);
  await assert.rejects(restore(dir, join(from, 'other')), /不是 team-harness backup 生成的备份/);
  assert.deepEqual(readdirSync(dir), []);
  await assert.rejects(restore(from, join(from, 'other')), /已有数据，不会覆盖/);
});
