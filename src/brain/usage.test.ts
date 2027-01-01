// Usage per turn (INV-05): the same numbers whether all turns are added up or only those a page shows.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, it } from 'node:test';
import { createUsageLedger } from '../gateway/index.ts';
import { pastTurns, SessionStore } from '../session/index.ts';
import { usageByTurn } from './usage.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-usage-'));
after(() => rmSync(dataDir, { recursive: true, force: true }));

it('counts from the ledger also when the session was renewed since, and from the agent itself without the relay', () => {
  const db = new DatabaseSync(':memory:');
  const store = new SessionStore(db);
  const who = { channel: 'feishu', id: 'on_1', name: '林晓' };
  const ask = (thread: string, n: number) =>
    store.enqueue(thread, `om_${thread}${n}`, { space: 'oc_1', thread }, who, '做') as number;
  const [a1, a2, b1] = [ask('a', 1), ask('a', 2), ask('b', 1)];
  const call = { commander: 'feishu:on_1', agentId: '', model: 'm', servedModel: 'm', path: '', status: 200 };
  const size = { input: 10, output: 1, cacheRead: 0, cacheCreation: 0, ttfbMs: 0, ms: 0, searches: 0 };
  createUsageLedger(db).record({ sessionKey: 'before-renewal', turnId: b1, ...call, ...size });
  const key = store.topic('a')?.sessionKey as string;
  const file = join(dataDir, 's', key, 'sdk-usage.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  const row = (turnId: number, input: number) =>
    JSON.stringify({ turnId, input, output: 0, cacheRead: 0, cacheCreation: 0, costUsd: 0, requests: 1 });
  writeFileSync(file, `${[row(a1, 5), row(a2, 7), row(a2, 8)].join('\n')}\n`);

  const of = (only?: Parameters<typeof usageByTurn>[2]) =>
    usageByTurn({ db, dataDir }, {}, only).map((u) => [u.turnId, u.input]);
  assert.deepEqual(
    new Map(of() as [number, number][]),
    new Map([
      [a1, 5],
      [a2, 15],
      [b1, 10],
    ]),
  );
  assert.deepEqual(of(pastTurns(db, { ids: [a2] })), [[a2, 15]]);
  assert.deepEqual(of(pastTurns(db, { ids: [b1] })), [[b1, 10]]);
  assert.deepEqual(of([]), []);
});
