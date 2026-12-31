// Fake systemctl, journalctl and loginctl: start and stop the brain from the service file without touching this
// account's real service, and work on machines without systemd.
// Only the few commands used by src/config/service.ts are recognized; no automatic restart, and an exit means failed.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ME = fileURLToPath(import.meta.url);

/** Returns the environment variables for the command under test; the service file, log and pid are all in dir. */
export function fakeSystemd(dir: string): Record<string, string> {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['systemctl', 'journalctl', 'loginctl']) {
    const file = join(bin, name);
    const run = `exec "${process.execPath}" --disable-warning=ExperimentalWarning "${ME}" ${name} "${dir}" "$@"`;
    writeFileSync(file, `#!/bin/sh\n${run}\n`);
    chmodSync(file, 0o755);
  }
  return { PATH: `${bin}:${process.env.PATH}`, XDG_CONFIG_HOME: dir };
}

const pidFile = (dir: string) => join(dir, 'pid');

/** The pid of the brain in the service, or undefined when it is not running. */
export function servicePid(dir: string): number | undefined {
  if (!existsSync(pidFile(dir))) return undefined;
  const pid = Number(readFileSync(pidFile(dir), 'utf8'));
  try {
    // A zombie nobody reaped counts as dead too.
    return /^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')) ? undefined : pid;
  } catch {
    return undefined;
  }
}

export async function stopService(dir: string) {
  const pid = servicePid(dir);
  if (pid) process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 200 && servicePid(dir); i++) await new Promise((r) => setTimeout(r, 100));
  rmSync(pidFile(dir), { force: true });
}

/** A quoted line in the service file: removes the quotes and systemd's escapes. */
const words = (line: string) =>
  [...line.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) =>
    (m[1] as string).replace(/\\(.)/g, '$1').replaceAll('%%', '%').replaceAll('$$', '$'),
  );

function start(dir: string) {
  const unit = readFileSync(join(dir, 'systemd/user/team-harness.service'), 'utf8').split('\n');
  const [cmd = '', ...args] = words(unit.find((l) => l.startsWith('ExecStart=')) ?? '');
  const env = unit.filter((l) => l.startsWith('Environment=')).flatMap(words);
  const log = openSync(join(dir, 'log'), 'a');
  const own = Object.fromEntries(env.map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  const child = spawn(cmd, args, {
    detached: true,
    stdio: ['ignore', log, log],
    env: { HOME: process.env.HOME, ...own },
  });
  writeFileSync(pidFile(dir), String(child.pid));
  child.unref();
}

if (process.argv[1] === ME) {
  const [name, dir = '', ...args] = process.argv.slice(2);
  const verb = args.find((a) => !a.startsWith('-'));
  if (name === 'journalctl') {
    // Like the real one: a leading <3> is the level, not content.
    const count = Number(args[args.indexOf('-n') + 1]);
    for (const line of readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean).slice(-count)) {
      const [, PRIORITY = '6', MESSAGE] = /^(?:<(\d)>)?(.*)$/.exec(line) ?? [];
      console.log(JSON.stringify({ __REALTIME_TIMESTAMP: `${Date.now()}000`, PRIORITY, MESSAGE }));
    }
  }
  if (name === 'systemctl' && verb === 'restart') {
    await stopService(dir);
    start(dir);
  }
  if (name === 'systemctl' && verb === 'disable') await stopService(dir);
  if (name === 'systemctl' && verb === 'is-active') {
    const up = servicePid(dir) !== undefined;
    console.log(up ? 'active' : 'failed');
    process.exit(up ? 0 : 3);
  }
}
