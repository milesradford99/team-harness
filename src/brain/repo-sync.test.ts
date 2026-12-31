// Contract test, D-127: which repositories the background updates, and that one it cannot update is logged once.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ResourceRef } from '../contracts/index.ts';
import { gitRepos, keepSynced } from './repo-sync.ts';

type Listed = ReturnType<Parameters<typeof gitRepos>[0]['list']>;

it('only named repositories of code platforms that are on', () => {
  const list = [
    { name: 'gh', git: '', resources: ['a/b', 'c/*'], sensitive: ['a/s'] },
    { name: 'off', git: '', off: true, resources: ['a/b'] },
    { name: 'logs', resources: ['x'] },
  ] as unknown as Listed;
  assert.deepEqual(gitRepos({ list: () => list }), [
    { system: 'gh', name: 'a/b' },
    { system: 'gh', name: 'a/s' },
  ]);
});

it('rounds do not overlap, a lasting failure is logged once, and nothing runs after stopping', async (t) => {
  const logged = t.mock.method(console, 'warn', () => {});
  const broken: ResourceRef = { system: 'gh', name: 'a/b' };
  let running = 0;
  let most = 0;
  let rounds = 0;
  const sync = async () => {
    most = Math.max(most, ++running);
    await delay(15);
    running--;
    rounds++;
    return [broken];
  };
  const stop = keepSynced({ sync }, () => [broken], 5);
  while (rounds < 3) await delay(5);
  stop();
  await delay(30);
  const done = rounds;
  await delay(40);
  assert.equal(rounds, done);
  assert.equal(most, 1);
  assert.equal(logged.mock.callCount(), 1);
});
