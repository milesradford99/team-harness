// The service's side of the program outside (D-122); src/host/host.test.ts has the two talking to each other.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, it } from 'node:test';
import { configure } from '../../test/support/brain.ts';
import { isInside } from '../computers/index.ts';
import { type Settings, Versions } from '../config/index.ts';
import { isInternal } from '../host/index.ts';
import { WaitStore } from '../session/index.ts';
import { fitsOutside, updateOutside, wanted } from './outside.ts';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'th-outside-'));
  mkdirSync(join(dir, 'data'));
  process.env.TH_OUTSIDE = join(dir, 'outside.json');
});
afterEach(() => {
  delete process.env.TH_OUTSIDE;
  rmSync(dir, { recursive: true, force: true });
});
const inVm = () =>
  writeFileSync(join(dir, 'outside.json'), JSON.stringify({ addresses: ['10.9.8.6', '10.9.8.7'], loopback: '' }));
const host = (said: object) => writeFileSync(join(dir, 'data/outside-host.json'), JSON.stringify(said));

it('INV-18: the program outside, which shares no code with the service, has the same idea of an internal address', () => {
  const edges =
    '9.255.255.255 10.0.0.0 10.255.255.255 11.0.0.0 172.15.255.255 172.16.0.0 172.31.255.255 172.32.0.0 192.167.255.255 192.168.0.0 192.168.255.255 192.169.0.0 100.63.255.255 100.64.0.0 100.127.255.255 100.128.0.0 127.0.0.1 128.0.0.0 0.0.0.0 169.254.1.1 8.8.8.8 :: ::1 ::2 fbff::1 fc00::1 fdff::1 fe00::1 fe80::1 2001:db8::1 ::ffff:10.0.0.1 ::ffff:8.8.8.8 localhost';
  for (const a of [...edges.split(' '), '']) assert.equal(isInternal(a), isInside(a), a);
});

it('INV-20: asks only for what is switched on, and of the web services only running ones meant for others', () => {
  inVm();
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const waits = new WaitStore(db);
  const at = { turnId: 1, threadKey: 'a', movedAt: 0, follow: false, until: 0, next: '' };
  const add = (kind: 'serve' | 'run', port: number, inside: boolean) =>
    waits.add({ ...at, kind, job: { key: `${port}`, name: `${port}`, command: 'x', dir: '/', port, inside } }).id;
  add('serve', 3001, true);
  add('serve', 3002, false);
  waits.end(add('serve', 3003, true), 'cancelled', '');
  add('run', 3004, true);
  const ports = (s: object) => wanted(s as Settings, waits).map((o) => `${o.address}:${o.port}`);
  assert.deepEqual(wanted(undefined, waits), []);
  assert.deepEqual(ports({}), ['10.9.8.6:3001']);
  // The address an admin chose is the one in the links, so web services are opened there too.
  const on = { computers: { listen: '10.9.8.7', port: 7440 }, taskPage: { listen: '10.9.8.7', port: 7443 } };
  assert.deepEqual(
    ports(on),
    [7440, 7441, 7443, 3001].map((p) => `10.9.8.7:${p}`),
  );
});

it('on a Linux machine an update has nothing to do outside', async () => {
  await updateOutside(join(dir, 'data'), undefined, 0);
  host({ protocol: 1 });
  fitsOutside(join(dir, 'data'), () => assert.fail('versions from before have no protocol'), undefined);
  assert.deepEqual(readdirSync(join(dir, 'data')), ['outside-host.json']);
});

it('an update ends without an answer from outside, and does not take an old one for it', async () => {
  inVm();
  host({ protocol: 1, updated: { id: 'old', changed: false } });
  await assert.rejects(updateOutside(join(dir, 'data'), undefined, 500), /电脑上的程序没有响应/);
  assert.deepEqual(readdirSync(join(dir, 'data')), ['outside-host.json'], 'the request is taken back');
});

it('a version for another program outside is refused, with the command that gets that one', () => {
  inVm();
  const fits = (protocol: number | undefined, branch?: string) => () =>
    fitsOutside(join(dir, 'data'), () => protocol, branch);
  assert.doesNotThrow(fits(2), 'nothing is known about the program outside');
  host({ protocol: 1 });
  assert.doesNotThrow(fits(1));
  assert.throws(fits(2, 'feat/x'), /team-harness vm update feat\/x/);
  assert.throws(fits(undefined, 'feat/old'), /版本过旧/, 'no program outside would help');
});

it('reads which program outside a version understands; one that does not say counts as too old', () => {
  const says = (text: string) => {
    mkdirSync(join(dir, 'versions/v1/dist/host'), { recursive: true });
    writeFileSync(join(dir, 'versions/v1/dist/host/protocol.js'), text);
    return new Versions(dir).protocol('v1');
  };
  assert.equal(says('export const PROTOCOL = 12;\n'), 12);
  assert.equal(says('export const OTHER = 12;\n'), undefined);
});

it('installing the service in the virtual machine again drops the proxy written down before, and has it read from the file', () => {
  // This account may have a real service: the process below only finds the systemctl made here, and another directory.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const name of ['systemctl', 'loginctl']) writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 });
  configure(join(dir, 'data'), { modelUrl: 'http://127.0.0.1:9', feishu: { appId: `cli_${'0'.repeat(16)}` } });
  const install = (proxy: Record<string, string>) => {
    const call = `import { startService } from '${new URL('./service.ts', import.meta.url)}'; console.log(startService('${dir}/data').join());`;
    const env = { HOME: dir, XDG_CONFIG_HOME: dir, PATH: bin, TH_OUTSIDE: join(dir, 'outside.json'), ...proxy };
    const said = execFileSync(process.execPath, ['--input-type=module', '-e', call], { env, encoding: 'utf8' });
    return said + readFileSync(join(dir, 'systemd/user/team-harness.service'), 'utf8');
  };
  assert.match(install({ HTTPS_PROXY: 'http://old:1' }), /old:1/);
  assert.match(install({}), /old:1/, 'on a Linux machine it stays');
  writeFileSync(join(dir, 'proxy.env'), '');
  const unit = install({});
  assert.doesNotMatch(unit, /old:1|HTTPS_PROXY/, 'nor does it say that it was kept');
  assert.doesNotMatch(install({ https_proxy: 'http://old:1' }), /old:1/);
  assert.ok(unit.includes(`\nEnvironmentFile=-${dir}/proxy.env\n`), unit);
});
