// Contract test, D-127: the `th-repo` command takes out one repository at a time and searches all of them in the
// mirrors, and only knows those the group can read in this turn.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import type { SessionRepo } from '../contracts/index.ts';
import { placeRepoCommand } from './repo-command.ts';

const root = mkdtempSync(join(tmpdir(), "th-repo it's "));
after(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });

function commit(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'x');
}

/** A remote and the service's mirror of it. */
function repo(name: string, files: Record<string, string>): SessionRepo & { url: string } {
  const url = join(root, 'remote', name);
  const mirror = join(root, 'mirrors', `${name}.git`);
  mkdirSync(url, { recursive: true });
  git(url, 'init', '-q');
  if (Object.keys(files).length) commit(url, files);
  git(root, 'clone', '-q', '--mirror', url, mirror);
  return { ref: { system: 'git', name: `acme/${name}` }, dir: `projects/${name}`, mirror, url };
}

function session(name: string) {
  const p = { bin: join(root, name, 'bin'), ws: join(root, name, 'ws') };
  for (const d of [p.bin, p.ws]) mkdirSync(d, { recursive: true });
  const run = (...args: string[]) => {
    const r = spawnSync(join(p.bin, 'th-repo'), args, { cwd: root, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { ...p, run, place: (repos: SessionRepo[]) => placeRepoCommand(p, repos) };
}

const HINT = 'If you need newer code, run th-repo sync [<name>...] and search again';

const order = repo('order', { 'a.ts': 'pay timeout\n', 'a.md': 'pay timeout\n' });
const pay = repo('pay', { 'b.ts': 'x\npay  timeout\n' });
const empty = repo('empty', {});

it('takes out only the one asked for, with the latest code even if the mirror is behind, and leaves it alone afterwards', () => {
  const s = session('open');
  s.place([order, pay]);
  commit(order.url, { 'new.ts': 'just pushed\n' });
  assert.equal(s.run('open', 'order').code, 0);
  assert.deepEqual(readdirSync(join(s.ws, 'projects')), ['order']);
  assert.equal(readFileSync(join(s.ws, 'projects/order/new.ts'), 'utf8'), 'just pushed\n');
  assert.equal(git(join(s.ws, 'projects/order'), 'remote', 'get-url', 'origin').trim(), order.url);

  writeFileSync(join(s.ws, 'projects/order/a.ts'), 'my change\n');
  const again = s.run('open', 'projects/order/', 'acme/pay');
  assert.equal(again.code, 0);
  assert.match(again.err, /projects\/order is already there and was not changed\nprojects\/pay is ready/);
  assert.equal(readFileSync(join(s.ws, 'projects/order/a.ts'), 'utf8'), 'my change\n');
});

it('when the remote cannot be reached, gives the copy in the mirror and says it may be old', () => {
  const s = session('offline');
  s.place([{ ...pay, url: join(root, 'nowhere') }]);
  const r = s.run('open', 'pay');
  assert.equal(r.code, 0);
  assert.match(r.err, /as of the last sync, at an unknown time/);
  assert.ok(existsSync(join(s.ws, 'projects/pay/b.ts')));
});

it('searches all of them without taking any out, with the options and paths of git grep; an empty one is skipped', () => {
  const s = session('search');
  s.place([empty, order, pay]);
  assert.equal(
    s.run('search', 'pay *timeout').out,
    'projects/order/a.md:1:pay timeout\nprojects/order/a.ts:1:pay timeout\nprojects/pay/b.ts:2:pay  timeout\n',
  );
  assert.equal(
    s.run('search', '-l', '-i', 'PAY', '--', '*.ts').out,
    'projects/order/a.ts\nprojects/pay/b.ts\n',
    'options, and only these paths',
  );
  assert.deepEqual(s.run('search', '-l', '', '--', '*b.ts').out, 'projects/pay/b.ts\n', 'files by name');
  assert.deepEqual(s.run('search', 'no such text'), {
    code: 1,
    out: '',
    err: `Nothing found\nLast sync: at an unknown time for projects/order, the oldest of these. ${HINT}\n`,
  });
  const wrong = s.run('search', '--no-such-option', 'x');
  assert.equal(wrong.code, 2);
  assert.equal(wrong.err.match(/no-such-option/g)?.length, 1, 'a wrong option is reported once, not per repository');
  assert.deepEqual(readdirSync(s.ws), []);
});

it('INV-06: one that is no longer in the list can be neither searched nor taken out; without any, the command is gone', () => {
  const s = session('withdrawn');
  s.place([order, pay]);
  assert.match(s.run('search', 'timeout').out, /projects\/pay\//);
  s.place([order]);
  assert.doesNotMatch(s.run('search', 'timeout').out, /projects\/pay\//);
  const r = s.run('open', 'pay');
  assert.equal(r.code, 1);
  assert.match(r.err, /pay is not among the repositories this chat can read/);
  assert.ok(!existsSync(join(s.ws, 'projects/pay')));
  s.place([]);
  assert.deepEqual(readdirSync(s.bin), []);
});

it('a search says when the oldest of those searched was last synced; projects the service keeps are never behind', () => {
  const s = session('marks');
  const mark = (r: SessionRepo, secondsAgo: number) =>
    writeFileSync(join(r.mirror, 'last-sync'), `${Math.floor(Date.now() / 1000) - secondsAgo}\n`);
  const kept = { ...repo('kept', { 'k.ts': 'pay timeout\n' }), url: 'team-harness://kept' };
  s.place([order, pay, kept]);
  const said = () => s.run('search', '-l', 'timeout').err;
  mark(order, 30);
  mark(pay, 3 * 60 + 5);
  assert.equal(said(), `Last sync: 3 minutes ago for projects/pay, the oldest of these. ${HINT}\n`);
  mark(order, 5 * 3600);
  assert.match(said(), /5 hours ago for projects\/order/);
  mark(order, 3 * 86_400);
  assert.match(said(), /3 days ago for projects\/order/);
  s.place([kept]);
  assert.equal(said(), '');
  for (const r of [order, pay]) rmSync(join(r.mirror, 'last-sync'));
});

it('tells the service which repositories were used, and sync waits for its answer', async (t) => {
  const asked: string[][] = [];
  let status = 200;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const [count, ...words] = body.split('\0').slice(0, -1);
    assert.deepEqual([req.method, req.url, Number(count)], ['POST', '/repos', words.length]);
    asked.push(words);
    res.writeHead(status).end(words[0] === 'sync' ? 'answer\n' : '');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const s = session('tell');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = async (...args: string[]) => {
    asked.length = 0;
    const p = spawn(join(s.bin, 'th-repo'), args, { env: { ...process.env, TH_TOOLS_URL: url }, cwd: root });
    let err = '';
    p.stderr.on('data', (c) => {
      err += c;
    });
    const [code] = await once(p, 'close');
    return { code, err, asked: [...asked] };
  };
  const kept = { ...repo('own', { 'k.ts': 'x\n' }), url: 'team-harness://own' };
  s.place([order, pay, kept]);
  assert.deepEqual((await run('search', 'timeout')).asked, [['used', 'git/acme/order', 'git/acme/pay']]);
  assert.deepEqual((await run('open', 'pay', 'nowhere')).asked, [['used', 'git/acme/pay']]);
  assert.deepEqual((await run('open', 'own')).asked, []);
  const all = ['sync', 'git/acme/order', 'git/acme/pay'];
  assert.deepEqual(await run('sync'), { code: 0, err: 'answer\n', asked: [all] });
  assert.deepEqual((await run('sync', 'projects/pay')).asked, [['sync', 'git/acme/pay']]);
  const mixed = await run('sync', 'own', 'nowhere');
  assert.deepEqual([mixed.code, mixed.asked], [1, []]);
  assert.match(mixed.err, /projects\/own is kept on this machine[\s\S]*nowhere is not among/);
  status = 422;
  assert.deepEqual(await run('sync', 'order'), { code: 1, err: 'answer\n', asked: [['sync', 'git/acme/order']] });
  assert.equal((await run('search', 'timeout')).code, 0, 'what the service says does not change the search');
});
