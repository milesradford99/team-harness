// Contract tests. D-69: the front desk sees the latest code every turn, and a repository it may no longer read is gone
// at once; unchanged ones are not placed again.
// D-05: repositories are under projects/, and the system prompt only says where the list is.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import type { SessionRepo } from '../contracts/index.ts';
import { refreshRepos, repoGuide, writeIndex } from './place-repos.ts';

const root = mkdtempSync(join(tmpdir(), 'front-repos-'));
after(() => rmSync(root, { recursive: true, force: true }));
const ws = join(root, 'ws');
const state = join(root, 'placed.json');
mkdirSync(ws);

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });

function repo(name: string): SessionRepo {
  const mirror = join(root, `${name}-mirror`);
  mkdirSync(mirror);
  git(mirror, 'init', '-q');
  commit(mirror, '一');
  return { ref: { system: 'git', name }, dir: name, mirror, url: `https://git.example/${name}.git` };
}
function commit(mirror: string, text: string) {
  writeFileSync(join(mirror, 'README.md'), text);
  git(mirror, 'add', '.');
  git(mirror, 'commit', '-q', '-m', text);
}
const read = (dir: string) => readFileSync(join(ws, dir, 'README.md'), 'utf8');

it('front desk repositories: new commits replace the old copy, unchanged ones stay, ones without read access are removed, and failures are tried again next time', async () => {
  const [order, pay] = [repo('order'), repo('pay')];
  assert.deepEqual(await refreshRepos(ws, state, [order, pay]), []);
  assert.deepEqual([read('order'), read('pay')], ['一', '一']);

  const untouched = statSync(join(ws, 'pay')).ino;
  commit(order.mirror, '二');
  await refreshRepos(ws, state, [order, pay]);
  assert.equal(read('order'), '二');
  assert.equal(statSync(join(ws, 'pay')).ino, untouched);

  await refreshRepos(ws, state, [order]);
  assert.deepEqual(
    readdirSync(ws),
    ['order'],
    'a repository that may not be read does not stay in the working directory',
  );

  const broken = { ...pay, mirror: join(root, 'nowhere') };
  assert.deepEqual(await refreshRepos(ws, state, [order, broken]), ['pay']);
  assert.ok(!existsSync(join(ws, 'pay')));
  assert.deepEqual(await refreshRepos(ws, state, [order, pay]), []);
  assert.equal(read('pay'), '一');
});

it('D-05: a front desk directory in the old flat layout moves under projects/ after an upgrade, with nothing old left', async () => {
  const at = join(root, 'moved');
  const placed = join(root, 'moved.json');
  mkdirSync(at);
  const old = repo('moved');
  await refreshRepos(at, placed, [old]);
  assert.deepEqual(readdirSync(at), ['moved']);
  await refreshRepos(at, placed, [{ ...old, dir: 'projects/moved' }]);
  assert.deepEqual(readdirSync(at), ['projects']);
  assert.ok(existsSync(join(at, 'projects/moved/README.md')));
});

it('D-05: the system prompt only says where the list is, however many repositories there are; the list has every one and follows changes in read access', () => {
  const at = join(root, 'many');
  mkdirSync(at);
  const one = { mirror: '/m', url: 'https://git.example/x.git' };
  const some = (n: number, base = 'projects/') =>
    Array.from({ length: n }, (_, i) => ({ ...one, ref: { system: 'git', name: `acme/r${i}` }, dir: `${base}r${i}` }));
  const index = () => readFileSync(join(at, 'projects/README.md'), 'utf8');

  assert.equal(repoGuide(some(1)), repoGuide(some(300)));
  assert.doesNotMatch(repoGuide(some(1)), /r0/);
  assert.match(repoGuide(some(1)), / projects\/README\.md/);
  assert.match(
    repoGuide(some(1), false, '/s/x/ws/'),
    /\/s\/x\/ws\/projects\/README\.md/,
    'working in another directory',
  );

  writeIndex(at, [], true);
  assert.deepEqual(readdirSync(at), [], 'nothing is written without repositories');
  writeIndex(at, some(21), true);
  assert.match(index(), /th-repo open <name>[\s\S]*th-repo search <pattern>/, 'the list explains the commands');
  assert.match(index(), /- projects\/r0\/: acme\/r0 on git, last sync unknown\n[\s\S]*- projects\/r20\/: /);
  writeFileSync(join(at, 'last-sync'), '1700000000\n');
  writeIndex(at, [{ ...some(1)[0], mirror: at } as SessionRepo], true);
  assert.match(index(), /r0 on git, last sync 2023-11-1[45] \d\d:\d\d [\w/]+\n/);
  writeIndex(at, some(2, ''), false);
  assert.doesNotMatch(index(), /th-repo/, 'the front desk cannot run commands');
  assert.match(
    index(),
    /- r1\/: acme\/r1 on git, last sync unknown\n$/,
    'a thread with the old flat layout is told the old place',
  );
  writeIndex(at, [], true);
  assert.doesNotMatch(index(), /acme|th-repo/);
});
