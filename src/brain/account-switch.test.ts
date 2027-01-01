// An earlier conversation of a thread (D-130) is found in whichever account it was in (D-105): only the current one
// moves along when the account changes, and a move leaves a shorter copy behind.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import type { Executor, PastEntry } from '../contracts/index.ts';
import type { AccountPick } from './account-pick.ts';
import { switching } from './account-switch.ts';

it('looks in every account and takes the longest copy', () => {
  const said = (text: string): PastEntry => ({ at: 0, kind: 'said', text });
  const records: Record<string, PastEntry[]> = { one: [said('1')], two: [said('1'), said('2')], three: [] };
  const executor = switching({
    ...{ dataDir: '/nowhere', db: new DatabaseSync(':memory:'), agent: 'claude-code', model: undefined },
    pick: { all: ['one', 'two', 'three'], first: 'one' } as unknown as AccountPick,
    known: () => [],
    open: (account) => ({ past: () => records[account] }) as unknown as Executor,
  });
  assert.equal(executor.past('k', 'id').length, 2);
});
