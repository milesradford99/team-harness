// Environment checks: having the programs does not mean the sandbox works, so it is really tried. bwrap and the others
// are fake here; real machines are in test/scenarios/install.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, it } from 'node:test';
import { checkMachine, NODE_RANGE } from './checks.ts';
import { nodeIsEnough } from './versions.ts';

const PATH = process.env.PATH;
let bin = '';
const program = (name: string, script = 'exit 0') =>
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), 'th-checks-'));
  process.env.PATH = bin;
  for (const name of ['git', 'bwrap', 'socat', 'rg']) program(name);
});
afterEach(() => {
  process.env.PATH = PATH;
  rmSync(bin, { recursive: true });
});
const check = (sandboxed = true) =>
  checkMachine(sandboxed, { platform: 'linux', node: '26.0.0' }).filter((c) => /沙箱|缺少|已安装/.test(c.text));

it('with everything installed, a sandbox is still started for real: it passes only if that works, and says why if not', () => {
  assert.deepEqual(
    check().map((c) => [c.level, c.text]),
    [
      ['ok', 'git、bwrap、socat、rg 已安装'],
      ['ok', '沙箱可正常启动'],
    ],
  );
  program('bwrap', '[ "$1" = --version ] || { echo "setting up uid map: Permission denied" >&2; exit 1; }');
  const [, bad] = check();
  assert.equal(bad?.level, 'fail');
  assert.match(bad?.text ?? '', /无法启动沙箱：.*Permission denied/);
});

it('names the missing programs; direct mode needs only git and does not try the sandbox', () => {
  rmSync(join(bin, 'bwrap'));
  rmSync(join(bin, 'rg'));
  assert.match(check()[0]?.text ?? '', /^缺少 bwrap、rg/);
  assert.ok(!check().some((c) => /可正常启动|无法启动沙箱：/.test(c.text)));
  assert.deepEqual(
    check(false).map((c) => c.text),
    ['git 已安装'],
  );
});

it('Node version: 22.21 or later, 24.14 or later, or 26 and up; the self-check, package.json and the install script agree', () => {
  const good = ['22.21.0', '22.24.0', '24.14.0', '24.24.0', '26.0.0', '27.1.0'];
  const bad = ['20.19.0', '22.20.0', '23.11.0', '24.0.0', '24.13.1', '25.9.0'];
  const root = join(import.meta.dirname, '../..');
  const { engines } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { engines: { node: string } };
  assert.equal(engines.node, NODE_RANGE);
  // Runs the actual line from the install script with fake version numbers.
  const sh = readFileSync(join(root, 'install.sh'), 'utf8');
  const ok = /NODE_OK="(.+)"/.exec(sh)?.[1] ?? '';
  const code = /node -e "(.+)" 2>/.exec(sh)?.[1]?.replace(`\${NODE_OK}`, ok) ?? '';
  const installs = (version: string) => {
    const js = code.replace('process.versions.node', `'${version}'`);
    return spawnSync(process.execPath, ['-e', js]).status === 0;
  };
  for (const [versions, fits] of [
    [good, true],
    [bad, false],
  ] as const)
    for (const v of versions) {
      assert.equal(nodeIsEnough(NODE_RANGE, v), fits, v);
      assert.equal(installs(v), fits, `install.sh ${v}`);
      assert.equal(checkMachine(false, { platform: 'linux', node: v })[0]?.level, fits ? 'ok' : 'fail', v);
    }
  assert.ok(nodeIsEnough(undefined) && nodeIsEnough('*'), 'a missing or unreadable version is let through');
});

it('only Linux is supported, and this is the one check that says so', () => {
  const last = checkMachine(true, { platform: 'darwin', node: '26.0.0' }).at(-1);
  assert.equal(last?.level, 'fail');
  assert.match(last?.fix ?? '', /Linux 虚拟机/);
});
