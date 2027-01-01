// Contract test, D-127: using a repository updates it afterwards, one at a time and not again right away; any use also
// updates the others once a day; a request only reaches what the turn's group can read.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ResourceRef } from '../contracts/index.ts';
import type { Caller } from '../tools/index.ts';
import { createRepoSync, gitRepos } from './repo-sync.ts';

type Listed = ReturnType<Parameters<typeof gitRepos>[0]['list']>;
const MIN = 60_000;
const HOUR = 60 * MIN;
const who: Caller = { sessionKey: 's', turnId: 1, commander: { channel: 'terminal', id: 'a', name: 'a' } };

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

describe('updating what was used', () => {
  let time: number;
  let marks: Map<string, number>;
  let broken: Set<string>;
  let rounds: string[][];
  let running: number;
  let most: number;
  let sync: ReturnType<typeof createRepoSync>;
  beforeEach(() => {
    time = 100 * HOUR;
    // Everything was synced an hour ago, but nobody has used `new`.
    marks = new Map(['a', 'b', 'c', 'secret'].map((n) => [n, time - HOUR]));
    broken = new Set();
    rounds = [];
    running = 0;
    most = 0;
    const shelf = {
      syncedAt: (r: ResourceRef) => marks.get(r.name),
      async sync(refs: ResourceRef[]) {
        rounds.push(refs.map((r) => r.name));
        most = Math.max(most, ++running);
        await delay(5);
        running--;
        for (const r of refs) if (!broken.has(r.name)) marks.set(r.name, time);
        return refs.filter((r) => broken.has(r.name));
      },
    };
    sync = createRepoSync({
      shelf: () => shelf,
      all: () => ['a', 'b', 'c', 'secret', 'new'].map((name) => ({ system: 'gh', name })),
      grounds: (_, ref) => (ref.name === 'secret' ? undefined : { by: 'test' }),
      now: () => time,
    });
  });
  const use = (...names: string[]) => sync.answer(who, ['used', ...names.map((n) => `gh/${n}`)]);
  const settle = () => delay(60);

  it('answers before updating, updates one at a time, and not again within 5 minutes', async () => {
    assert.deepEqual(await use('a', 'b'), { ok: true, text: '' });
    assert.deepEqual(rounds, [['a']], 'still at the first');
    await use('a', 'b', 'c');
    await settle();
    assert.deepEqual(rounds, [['a'], ['b'], ['c']]);
    assert.equal(most, 1);
    time += 4 * MIN;
    await use('a');
    assert.equal(rounds.length, 3);
    time += MIN;
    await use('a');
    await settle();
    assert.deepEqual(rounds.slice(3), [['a']]);
  });

  it('any use updates the others last synced over a day ago, whatever the group; one nobody has used is left out', async () => {
    time += 22 * HOUR;
    await use('a');
    await settle();
    assert.deepEqual(rounds, [['a']]);
    time += HOUR;
    await use('b');
    await settle();
    assert.deepEqual(rounds.slice(1).flat().sort(), ['b', 'c', 'secret']);
  });

  it('one that cannot be updated is not tried by every use, and is logged once until it works again', async (t) => {
    const logged = t.mock.method(console, 'warn', () => {});
    broken.add('a');
    for (let i = 0; i < 3; i++) {
      await use('a');
      await use('a');
      await settle();
      time += 5 * MIN;
    }
    assert.equal(rounds.length, 3);
    assert.equal(logged.mock.callCount(), 1);
    broken.clear();
    await use('a');
    await settle();
    time += 5 * MIN;
    broken.add('a');
    await use('a');
    await settle();
    assert.equal(logged.mock.callCount(), 2);
  });

  it('INV-04: names the group cannot read, or that are not registered, reach nothing', async () => {
    await use('secret', '../../x', 'new');
    assert.equal((await sync.answer(who, ['sync', 'gh/secret', 'gh/../../x'])).ok, false);
    assert.equal((await sync.answer(who, ['other', 'gh/a'])).ok, false);
    await settle();
    assert.deepEqual(rounds, []);
  });

  it('sync waits, does not care how recent the last one was, and says which failed', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const good = await sync.answer(who, ['sync', 'gh/a', 'gh/b']);
    assert.equal(good.ok, true);
    assert.match(good.text, /a.*b/);
    assert.equal(running, 0);
    broken.add('b');
    const r = await sync.answer(who, ['sync', 'gh/a', 'gh/b']);
    assert.equal(r.ok, false);
    assert.match(r.text, /\bb\b/);
    assert.doesNotMatch(r.text, /\ba\b/);
    assert.deepEqual(rounds, [
      ['a', 'b'],
      ['a', 'b'],
    ]);
  });

  it('nothing more is updated after stopping', async () => {
    await use('a', 'b', 'c');
    sync.stop();
    await settle();
    assert.deepEqual(rounds, [['a']]);
  });
});
