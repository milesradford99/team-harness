// Contract (session, config and executor, src/contracts/repos.ts): business repositories live under projects/ in the
// working directory, each at its own path (D-05).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { SessionRepo } from '../contracts/index.ts';
import { createRepoShelves, placesOf } from './mirrors.ts';
import { Projects } from './projects.ts';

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

it('D-127: a place once given stays, and is not given to a repository added later', () => {
  const had = [{ ref: { system: 'github', name: 'acme/web' }, dir: 'projects/web' }];
  assert.deepEqual(placesOf(on('github', 'acme/web', 'shop/web', 'acme/api'), had), [
    'projects/web',
    'projects/github-shop-web',
    'projects/api',
  ]);
  assert.deepEqual(placesOf(on('github', 'shop/Web'), had), ['projects/github-shop-Web'], 'even when it was withdrawn');
});

describe('D-127: turns use the mirrors as they are, and the background updates them', () => {
  const root = mkdtempSync(join(tmpdir(), 'mirrors-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = (dir: string, text: string) => git(dir, 'commit', '-q', '--allow-empty', '-m', text);
  const make = (name: string) => {
    const dir = join(root, 'remote', name);
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q');
    commit(dir, 'one');
    return dir;
  };
  const newest = (repos: SessionRepo[]) => repos.map((r) => git(r.mirror, 'log', '-1', '--format=%s'));
  const shelfAt = (dataDir: string) =>
    createRepoShelves({
      dataDir: join(root, dataDir),
      source: async (ref) => ({ url: join(root, 'remote', ref.name) }),
      projects: new Projects(join(root, dataDir)),
    })(false);

  it('the first use fetches; later ones do not, until the background has', async () => {
    const remote = make('a');
    const refs = on('git', 'a');
    const shelf = shelfAt('d1');
    assert.deepEqual(newest((await shelf.list(refs, [])).repos), ['one']);
    commit(remote, 'two');
    assert.deepEqual(newest((await shelf.list(refs, [])).repos), ['one']);
    assert.deepEqual(newest((await shelfAt('d1').list(refs, [])).repos), ['one'], 'nor after a restart');
    assert.deepEqual(await shelf.sync(refs), []);
    assert.deepEqual(newest((await shelf.list(refs, [])).repos), ['two']);
  });

  it('the background leaves out repositories nobody has used', async () => {
    make('unused');
    assert.deepEqual(await shelfAt('d2').sync(on('git', 'unused')), []);
    assert.ok(!existsSync(join(root, 'd2/mirrors/git/unused.git')));
  });

  it('one that cannot be fetched is not tried again by every turn, and is back once the background gets it', async () => {
    const refs = on('git', 'late');
    const shelf = shelfAt('d3');
    assert.deepEqual((await shelf.list(refs, [])).failed, refs);
    const remote = make('late');
    assert.deepEqual((await shelf.list(refs, [])).failed, refs);
    assert.deepEqual(await shelf.sync(refs), []);
    assert.deepEqual(newest((await shelf.list(refs, [])).repos), ['one']);
    rmSync(remote, { recursive: true });
    assert.deepEqual(await shelf.sync(refs), refs, 'a failed update is reported');
    assert.deepEqual(newest((await shelf.list(refs, [])).repos), ['one'], 'and the previous copy is still used');
  });
});
