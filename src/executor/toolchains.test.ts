// Toolchains installed in the home directory: usable in the sandbox without opening anything else in the home directory
// (INV-01, D-68).
import assert from 'node:assert/strict';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkTools } from './tool-check.ts';
import { homeRules, machineRules, toolPath } from './toolchains.ts';

const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
const node = dirname(process.execPath);

describe('INV-01: toolchains in the home directory', () => {
  // Not in the system's /tmp, which is empty in the sandbox.
  const home = realpathSync(mkdtempSync(join(homedir(), '.th-t')));
  const path = (...dirs: string[]) => {
    process.env.PATH = dirs.map((d) => join(home, d)).join(delimiter);
  };
  /** An executable script, written for the shell. */
  const program = (file: string, body: string) => {
    mkdirSync(dirname(join(home, file)), { recursive: true });
    writeFileSync(join(home, file), `#!/bin/sh\n${body}\n`);
    chmodSync(join(home, file), 0o755);
  };

  before(() => {
    process.env.HOME = home;
  });
  after(() => {
    Object.assign(process.env, saved);
    rmSync(home, { recursive: true, force: true });
  });

  it('symlinks in PATH become real directories, missing ones are dropped, and the current Node is always included', () => {
    mkdirSync(join(home, 'tools/v1/bin'), { recursive: true });
    symlinkSync(join(home, 'tools/v1'), join(home, 'tools/current'));
    path('tools/current/bin', 'gone');
    assert.deepEqual(toolPath(), [node, join(home, 'tools/v1/bin')]);
  });

  it('INV-01: a shim is replaced by the real program, and only its own files in the installation directory are opened', () => {
    const root = join(home, '.asdf/installs/golang/1.25/go');
    for (const d of ['bin', 'pkg', 'src']) mkdirSync(join(root, d), { recursive: true });
    program('.asdf/shims/go', `echo ${root}`);
    path('.asdf/shims');
    assert.deepEqual(toolPath(), [node, join(root, 'bin'), join(home, '.asdf/shims')]);
    assert.deepEqual(
      homeRules([]).allowRead.sort(),
      [join(home, '.asdf/shims'), ...['bin', 'pkg', 'src'].map((d) => join(root, d))].sort(),
    );
  });

  it('INV-01: with tools installed right in ~/.local, sign-in data next to them still cannot be read', () => {
    for (const d of ['lib', 'share/keyrings']) mkdirSync(join(home, '.local', d), { recursive: true });
    program('.local/bin/npm', `echo ${join(home, '.local')}`);
    path('.local/bin');
    assert.deepEqual(homeRules([]), {
      denyRead: [home],
      allowRead: [join(home, '.local/bin'), join(home, '.local/lib')],
    });
  });

  it('INV-01: without the shared environment, everything at the top that is not part of the system is hidden, and an entry in PATH cannot open all of it again', () => {
    path('.local/bin');
    process.env.PATH += `${delimiter}/`;
    const { denyRead, allowRead } = machineRules([]);
    const system = /^\/(usr|s?bin|lib(32|64|x32)?|etc|dev|proc|sys|nix)$/;
    const seen = readdirSync('/').map((name) => `/${name}`);
    const left = seen.filter((d) => !denyRead.includes(d) && !lstatSync(d).isSymbolicLink());
    assert.deepEqual(
      left.filter((d) => !system.test(d)),
      [],
    );
    assert.ok(left.includes('/usr') && left.includes('/etc'), 'programs still find what they need');
    assert.ok(denyRead.includes(home) && denyRead.includes('/run') && denyRead.includes('/var'));
    assert.ok(!allowRead.includes('/'));
    assert.ok(allowRead.includes(join(home, '.local/bin')));
  });

  it('INV-01: a tool that a link in a system directory leads to is opened too, and the certificate of a private CA only if it exists', () => {
    // As with /usr/local/bin/go -> /opt/go/bin/go; /dev/shm is a system directory this test may write to.
    const links = mkdtempSync('/dev/shm/th-t');
    const ca = process.env.NODE_EXTRA_CA_CERTS;
    try {
      const root = join(home, 'apart/go');
      program('apart/go/bin/go', `echo ${root}`);
      symlinkSync(join(root, 'bin/go'), join(links, 'go'));
      process.env.PATH = links;
      writeFileSync(join(home, 'ca.pem'), '');
      process.env.NODE_EXTRA_CA_CERTS = join(home, 'ca.pem');
      const opened = machineRules([]).allowRead;
      assert.ok(opened.includes(join(root, 'bin')) && opened.includes(join(home, 'ca.pem')));
      symlinkSync(join(home, 'ca.pem'), join(links, 'ca.pem'));
      process.env.NODE_EXTRA_CA_CERTS = join(links, 'ca.pem');
      assert.ok(machineRules([]).allowRead.includes(join(home, 'ca.pem')), 'what a link leads to is opened');
      process.env.NODE_EXTRA_CA_CERTS = join(home, 'gone.pem');
      assert.ok(!machineRules([]).allowRead.includes(join(home, 'gone.pem')));
    } finally {
      rmSync(links, { recursive: true, force: true });
      if (ca === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
      else process.env.NODE_EXTRA_CA_CERTS = ca;
    }
  });

  it('self-check: tries them in a real sandbox and tells usable ones from unusable ones', async () => {
    symlinkSync(node, join(home, 'node-link'));
    program('broken/go', 'echo 缺少标准库 >&2; exit 3');
    path('node-link', 'broken');
    process.env.PATH += `${delimiter}${saved.PATH}`;
    assert.deepEqual(await checkTools(join(home, 'd')).then((all) => all.slice(0, 2)), [
      { name: 'npm' },
      { name: 'Go', problem: '缺少标准库（退出码 3）' },
    ]);
  });
});
