// Contract test, D-127: a task's repositories follow what its group can read now, in both directions, and one keeps its
// place in the working directory even while it may not be read.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ResourceRef, SessionRepo } from '../contracts/index.ts';
import type { Turn } from './store.ts';
import { TopicRepos, type TopicReposOptions } from './topic-repos.ts';

const ref = (name: string): ResourceRef => ({ system: 'git', name });

it('repositories opened later are added, withdrawn ones are left out but remembered, and a failure is said once', async () => {
  let readable = ['a', 'broken'].map(ref);
  let stored: SessionRepo[] | undefined;
  const given: string[][] = [];
  const facts: string[] = [];
  const o = {
    desk: { readable: () => readable, nameOf: (r: ResourceRef) => r.name },
    bots: {
      shelf: () => ({
        list: async (refs: ResourceRef[], had: SessionRepo[]) => {
          given.push(had.map((r) => r.ref.name));
          const ok = refs.filter((r) => r.name !== 'broken');
          return {
            repos: ok.map((r) => ({ ref: r, dir: `projects/${r.name}`, url: 'u', mirror: 'm' })),
            failed: refs.filter((r) => r.name === 'broken'),
          };
        },
      }),
    },
    store: {
      topic: () => ({ repos: stored }),
      setRepos: (_: string, repos: SessionRepo[]) => {
        stored = repos;
      },
    },
    replies: { update: (_: number, change: (v: { facts: string[] }) => void) => change({ facts }) },
    scope: () => 'g',
    log: () => {},
  } as unknown as TopicReposOptions;
  const repos = new TopicRepos(o);
  const next = async () => (await repos.repos({ threadKey: 't', thread: {} } as Turn)).map((r) => r.ref.name);

  assert.deepEqual(await next(), ['a']);
  assert.equal(facts.length, 1);
  readable = ['a', 'b', 'broken'].map(ref);
  assert.deepEqual(await next(), ['a', 'b']);
  readable = ['b'].map(ref);
  assert.deepEqual(await next(), ['b']);
  readable = ['a', 'b'].map(ref);
  assert.deepEqual(await next(), ['a', 'b']);
  assert.deepEqual(given.at(-1)?.sort(), ['a', 'b'], 'the place of the withdrawn one was kept');
  assert.equal(facts.length, 1);
});
