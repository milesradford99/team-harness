// Shared setup for the update and preview scenarios: the maintainer's repository, and a machine installed with
// install.sh with the service running.
// The install script is real and dependencies are linked from the repository; the fake systemd starts the service
// (fake-systemd.ts), and Feishu is a mock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrainProcess, configure, until } from './brain.ts';
import { fakeSystemd, stopService } from './fake-systemd.ts';
import { type Lab, rows, writeSecrets } from './lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from './mock-feishu.ts';
import { text, WebClient } from './web-client.ts';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const CHAT = 'oc_team';

export type Installed = Awaited<ReturnType<typeof install>>;

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

/** A small one among the large files that an update turns into hard links. */
export const BIG_FILE = 'node_modules/@larksuiteoapi/node-sdk/lib/index.js';

/**
 * A Node directory whose npm downloads nothing: `npm ci` hard-links the dependencies installed in the repository, and
 * everything else works as usual. A real install writes 450 MB per version, and with a dozen versions here a test run
 * would write 10 GB. Whether `npm ci` would fail on a mismatched lockfile is checked by governance
 * (scripts/governance/tests.ts).
 * The product only uses the npm next to its own Node, so Node is placed with it.
 */
function linkedNode(dir: string): string {
  const npm = execFileSync('sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).trim();
  linkSync(realpathSync(process.execPath), join(dir, 'node'));
  const from = join(ROOT, 'node_modules');
  const lines = [
    '#!/bin/sh',
    `[ "$1" = ci ] || exec "${npm}" "$@"`,
    `cp -al "${from}" node_modules && cp --remove-destination "${join(ROOT, BIG_FILE)}" ${BIG_FILE}`,
  ];
  writeFileSync(join(dir, 'npm'), `${lines.join('\n')}\n`, { mode: 0o755 });
  return dir;
}

/** Installs, starts the service and opens the admin console. Call stop when done. */
export async function install(lab: Lab) {
  const feishu = await MockFeishu.start();
  feishu.members.set(CHAT, [['ou_pm', 'pm-bob']]);
  /** The maintainer's repository; the source on the machine is cloned from it. */
  const upstream = lab.dir('up-');
  for (const f of git(ROOT, 'ls-files', '-co', '--exclude-standard').split('\n')) {
    if (!existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(upstream, f)), { recursive: true });
    cpSync(join(ROOT, f), join(upstream, f));
  }
  git(upstream, 'init', '-q', '-b', 'main');
  git(upstream, 'add', '-A');
  git(upstream, 'commit', '-qm', '第一版');
  const clone = join(lab.dir('src-'), 'team-harness');
  git(ROOT, 'clone', '-q', upstream, clone);

  const units = lab.dir('units-');
  const prefix = lab.dir('app-');
  const dataDir = lab.dir('d-');
  const env = fakeSystemd(units);
  env.PATH = `${linkedNode(lab.dir('node-'))}:${env.PATH}`;
  for (const k of ['HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'])
    if (process.env[k]) env[k] = process.env[k] as string;

  const bin = join(prefix, 'bin/team-harness');
  const versions = () => readdirSync(join(prefix, 'lib/team-harness/versions')).sort();
  const run = (...words: string[]) => BrainProcess.command(bin, [...words, '--data-dir', dataDir], env);
  const version = async () => (await run('--version')).stdout.trim();
  const pulse = () => rows(dataDir, 'SELECT version FROM pulse')[0]?.version;

  execFileSync(join(clone, 'install.sh'), ['--prefix', prefix, '--no-start'], {
    stdio: 'pipe',
    env: { ...process.env, ...env },
  });
  const first = await version();
  configure(dataDir, { modelUrl: lab.modelUrl, feishu: { appId: APP_ID, domain: feishu.url } });
  writeSecrets(dataDir, { feishu: APP_SECRET, model: 'k' });
  assert.match((await run('service', 'install')).stdout, /服务已启动/);
  await until(() => feishu.connections === 1, 30_000, 'the service is connected to Feishu');
  assert.equal((await run('open', `feishu:${CHAT}`)).status, 0);
  const web = await WebClient.start(bin, ['--data-dir', dataDir], env);
  await web.press('finish');

  /** Merges a change into the maintainer's repository and returns the version ID after installing. */
  function merge(subject: string, file: string, change: (old: string) => string): string {
    const path = join(upstream, file);
    const next = change(readFileSync(path, 'utf8'));
    assert.notEqual(next, readFileSync(path, 'utf8'), `${file} was not changed`);
    writeFileSync(path, next);
    git(upstream, 'commit', '-qam', subject);
    return `0.1.0-${git(upstream, 'rev-parse', 'HEAD').slice(0, 7)}`;
  }

  /**
   * Waits for an update or rollback to end. The admin console moves to another process meanwhile and is out of reach
   * for a few seconds.
   */
  async function settled() {
    for (let i = 0; i < 1200; i++) {
      try {
        const { headers } = await web.raw('part/changing');
        if (headers['x-done'] === 'version') return text((await web.open('version')).body);
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('the update never ended');
  }

  async function stop() {
    await web.stop();
    await stopService(units);
    feishu.close();
  }

  const places = { upstream, prefix, dataDir, units };
  return { ...places, feishu, web, first, versions, run, version, pulse, merge, settled, stop };
}
