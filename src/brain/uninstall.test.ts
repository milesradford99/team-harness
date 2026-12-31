// Uninstalling (D-125): what is deleted, what is kept and when nothing at all may be deleted. That the page, the service and a
// real installation go together is in test/scenarios/update.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { Lab } from '../../test/support/lab.ts';
import { Versions } from '../config/index.ts';
import { startPulse } from './pulse.ts';
import { openState } from './state.ts';
import { uninstall } from './uninstall.ts';
import { startWeb } from './web/server.ts';

const lab = new Lab([], { inMemory: true });
after(() => lab.close());

function installed() {
  const [prefix, home, dataDir] = [lab.dir('app-'), lab.dir('home-'), lab.dir('data-')];
  const root = join(prefix, 'lib/team-harness');
  const at = join(root, 'versions/1/dist/brain');
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'cli.js'), '');
  symlinkSync('versions/1', join(root, 'current'));
  mkdirSync(join(prefix, 'bin'));
  const command = join(prefix, 'bin/team-harness');
  symlinkSync('../lib/team-harness/current/dist/brain/cli.js', command);
  const state = openState(dataDir);
  // Like Go's module cache: cannot be deleted as it is.
  mkdirSync(join(dataDir, 's/x'), { recursive: true });
  writeFileSync(join(dataDir, 's/x/file'), '');
  mkdirSync(join(dataDir, 's/ro'), { mode: 0o500 });
  const stops: string[] = [];
  const runner = {
    start: () => [],
    // Everything still has to be there when the service stops.
    stop: () => stops.push([dataDir, root].every(existsSync) ? 'in time' : 'late') > 0,
    installed: () => true,
  };
  return { root, home, dataDir, command, state, stops, runner, versions: new Versions(root) };
}

it('keeps the data unless told otherwise: the service, the program and its command go', async () => {
  const m = installed();
  assert.deepEqual(await uninstall(m.state, { ...m, data: false }), { left: [] });
  assert.deepEqual(m.stops, ['in time']);
  for (const gone of [m.root, m.command]) assert.ok(!lstatSync(gone, { throwIfNoEntry: false }), gone);
  assert.ok(existsSync(join(m.dataDir, 's/x/file')));
  assert.deepEqual(readdirSync(m.home), []);
  m.state.db.close();
});

it('leaves the command alone if it leads to another installation', async () => {
  const [m, other] = [installed(), installed()];
  rmSync(m.command);
  symlinkSync(other.command, m.command);
  await uninstall(m.state, { ...m, data: false });
  assert.ok(existsSync(m.command));
  assert.ok(!existsSync(m.root));
  for (const { state } of [m, other]) state.db.close();
});

it('deletes the data only after a backup, also when the data directory is a link; a command of the same name that belongs to something else stays', async () => {
  const m = installed();
  rmSync(m.command);
  writeFileSync(m.command, '#!/bin/sh\necho mine\n');
  // The shared environment has files of other subuids, which this account cannot delete directly.
  const env = join(m.dataDir, 'env/1/var');
  mkdirSync(env, { recursive: true });
  const own = 'touch "$0/f" && chown -R 5:5 "$0"';
  const made = spawnSync('unshare', ['--user', '--map-root-user', '--map-auto', '--', 'sh', '-c', own, env]);
  if (made.status === 0) assert.throws(() => rmSync(env, { recursive: true }));
  const link = join(lab.dir('link-'), 'd');
  symlinkSync(m.dataDir, link);
  const { backup, left } = await uninstall({ ...m.state, dataDir: link }, { ...m, data: true });
  assert.deepEqual([left, m.stops], [[], ['in time']]);
  assert.match(backup ?? '', /team-harness-.*\.tar\.gz$/);
  assert.deepEqual([join(m.home, readdirSync(m.home)[0] ?? '')], [backup]);
  for (const gone of [m.dataDir, link, m.root]) assert.ok(!lstatSync(gone, { throwIfNoEntry: false }), gone);
  assert.match(readFileSync(m.command, 'utf8'), /mine/);
  m.state.db.close();
});

it('changes nothing if the backup fails, if the home directory is inside the data directory, or while an update runs', async () => {
  const m = installed();
  const inside = join(m.dataDir, 'home');
  mkdirSync(inside);
  await assert.rejects(uninstall(m.state, { ...m, data: true, home: inside }), /包含主目录/);
  await assert.rejects(uninstall(m.state, { ...m, data: true, home: m.dataDir }), /包含主目录/);
  rmSync(m.home, { recursive: true });
  symlinkSync('/proc/1', m.home);
  await assert.rejects(uninstall(m.state, { ...m, data: true }));
  const release = m.versions.lock();
  await assert.rejects(uninstall(m.state, { ...m, data: false }), /正在进行/);
  release();
  assert.deepEqual(m.stops, []);
  for (const kept of [m.root, m.command, join(m.dataDir, 's/x/file')]) assert.ok(existsSync(kept), kept);
  m.state.db.close();
});

it('on the page: the name has to be right to delete the data; in a virtual machine or a terminal it only says what to do; afterwards every address shows the last page', async () => {
  const m = installed();
  let left = false;
  let service = true;
  const runner = { ...m.runner, installed: () => service };
  const web = await startWeb(m.state, { ...m, runner, leave: () => (left = true) });
  const headers = { origin: new URL(web.url).origin };
  const press = async (fields: Record<string, string>) => {
    const body = new URLSearchParams(fields);
    return (await fetch(`${web.url}do/uninstall`, { method: 'POST', headers, body })).text();
  };
  const outside = join(lab.dir('vm-'), 'outside.json');
  try {
    await press({ data: 'delete' });
    await press({ data: 'delete', name: 'team' });
    process.env.TH_OUTSIDE = outside;
    writeFileSync(outside, JSON.stringify({ addresses: ['10.9.8.7'], loopback: '127.0.0.2' }));
    await press({});
    assert.deepEqual(m.stops, []);
    assert.ok(existsSync(m.root) && existsSync(m.dataDir));
    delete process.env.TH_OUTSIDE;
    // Running, but not as a system service.
    const pulse = startPulse(m.state.db, () => true);
    service = false;
    assert.doesNotMatch(await press({}), /已卸载/);
    assert.deepEqual(m.stops, []);
    pulse();
    service = true;
    assert.match(await press({}), /Team Harness 已卸载[\s\S]*数据已保留/);
    assert.ok(!existsSync(m.root) && existsSync(m.dataDir));
    assert.match(await (await fetch(`${web.url}bots`)).text(), /Team Harness 已卸载/);
    assert.equal((await fetch(`${web.url}part/checks`)).headers.get('x-done'), './', 'other tabs move on to it');
    assert.equal(left, false, 'the browser gets time to load it');
  } finally {
    delete process.env.TH_OUTSIDE;
    await web.close();
    m.state.db.close();
  }
});
