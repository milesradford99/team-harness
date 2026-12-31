// How many days a grant from the command line lasts: a wrong value must fail on the spot, not become a grant that never
// expires.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { accessCommand } from './access-commands.ts';
import type { State } from './state.ts';

it('a --days value that is not a positive number fails and grants nothing; only a valid one grants', async () => {
  const db = new DatabaseSync(':memory:');
  const state = { db, dataDir: '/nonexistent' } as State;
  const grant = (days: string) => accessCommand(state, ['grant', 'feishu:pm', 'write', '业务'], { days });
  const granted = () => db.prepare('SELECT count(*) AS n FROM relations').get()?.n;
  for (const bad of ['0', '-3', 'abc']) await assert.rejects(grant(bad), /--days 应为正整数/);
  assert.equal(granted(), 0);
  assert.match((await grant('30')) ?? '', /feishu:pm/);
  assert.equal(granted(), 1);
});
