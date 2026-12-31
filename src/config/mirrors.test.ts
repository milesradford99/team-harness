// Contract (session, config and executor, src/contracts/repos.ts): business repositories live under projects/ in the
// working directory, each at its own path (D-05).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { placesOf } from './mirrors.ts';

const on = (system: string, ...names: string[]) => names.map((name) => ({ system, name }));

it('D-05: every repository is under projects/; duplicates, hidden names and names that would overwrite the list use the full name', () => {
  assert.deepEqual(placesOf(on('github', 'acme/order', 'acme/docs', 'acme/claude')), [
    'projects/order',
    'projects/docs',
    'projects/claude',
  ]);
  assert.deepEqual(
    placesOf([...on('github', 'acme/web', 'acme/.github', 'acme/README.md'), ...on('gitlab', 'x/y/Web')]),
    [
      'projects/github-acme-web',
      'projects/github-acme-.github',
      'projects/github-acme-README.md',
      'projects/gitlab-x-y-Web',
    ],
  );
});
