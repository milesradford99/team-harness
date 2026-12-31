// Contract tests: whether a pull request's current commit was pushed from this session (D-110). Uses real git; just
// checking out or fetching someone's branch does not count, or their pull request would be taken for ours.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { hasPushed } from './pushed.ts';
import { sessionPaths } from './session-dir.ts';

const root = mkdtempSync(join(tmpdir(), 'th-pushed-'));
after(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => {
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  return execFileSync('git', [...who, ...args], { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
};
const commit = (cwd: string) => {
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'x');
  return git(cwd, 'rev-parse', 'HEAD');
};
const dirOf = (key: string) => {
  const { ws } = sessionPaths(root, key);
  mkdirSync(join(ws, 'projects'), { recursive: true });
  return join(ws, 'projects', 'shop');
};

it('counts only what was pushed, from the main directory or a worktree; checking out or fetching what others pushed does not', () => {
  const hub = join(root, 'hub.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', hub);
  const mine = dirOf('mine');
  git(root, 'clone', '-q', hub, mine);
  commit(mine);
  git(mine, 'push', '-q', 'origin', 'HEAD:main');
  const has = (key: string, sha: string, branch: string) => hasPushed(root, key, { sha, branch });

  git(mine, 'checkout', '-q', '-b', 'fix/page');
  const a = commit(mine);
  assert.equal(has('mine', a, 'fix/page'), false, 'not pushed yet');
  git(mine, 'push', '-q', 'origin', 'fix/page');
  assert.equal(has('mine', a, 'fix/page'), true);
  assert.equal(has('mine', a, 'main'), false, 'another branch');

  const tree = join(root, 'tree');
  git(mine, 'worktree', 'add', '-q', tree, '-b', 'f2');
  const b = commit(tree);
  git(tree, 'push', '-q', 'origin', 'f2');
  assert.equal(has('mine', b, 'f2'), true);

  const theirs = dirOf('theirs');
  git(root, 'clone', '-q', hub, theirs);
  git(theirs, 'checkout', '-q', 'fix/page');
  assert.equal(has('theirs', a, 'fix/page'), false, 'only checked out');
  const d = commit(theirs);
  git(theirs, 'push', '-q', 'origin', 'fix/page');
  git(mine, 'fetch', '-q');
  assert.equal(has('mine', d, 'fix/page'), false, 'fetched what someone else pushed');
  assert.equal(has('theirs', d, 'fix/page'), true);
});

it('malformed branch names, missing directories and links that point outside are not read (INV-01)', () => {
  const sha = 'a'.repeat(40);
  for (const branch of ['../../../../x', '', 'a b', 'HEAD'])
    assert.equal(hasPushed(root, 'mine', { sha, branch }), false);
  assert.equal(hasPushed(root, 'nobody', { sha, branch: 'main' }), false);
  const mine = sessionPaths(root, 'mine').ws;
  const link = dirOf('link');
  symlinkSync(join(mine, 'projects', 'shop'), link);
  const head = { sha: git(join(mine, 'projects', 'shop'), 'rev-parse', 'origin/main'), branch: 'main' };
  assert.equal(hasPushed(root, 'mine', head), true);
  assert.equal(hasPushed(root, 'link', head), false);
});
