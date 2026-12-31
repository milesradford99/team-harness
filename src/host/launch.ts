// Starts the version in use of the program outside (D-122). Installing copies this file to the top of its directory,
// where the command and starting with the computer point to; updates do not touch it, so it has to stay small and may
// not import anything of ours.
//
// `run` is what stays running. A new version that does not reach the service within a minute is replaced by the one
// before; starting the virtual machine first does not count. The virtual machine keeps running meanwhile.
import { spawn } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
process.env.TH_HOST_ROOT = root;
const TRIAL_MS = Number(process.env.TH_HOST_TRIAL_MS ?? 60_000);
const BOOT_MS = 21 * 60_000;
/** The exit code for: start again, `current` may be another version now. */
const AGAIN = 75;

const read = (name: string) => {
  try {
    return readFileSync(join(root, name), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
};
const write = (name: string, text: string) => {
  writeFileSync(join(root, `${name}.next`), text);
  renameSync(join(root, `${name}.next`), join(root, name));
};
const drop = (name: string) => rmSync(join(root, name), { force: true });
const entry = (id: string | undefined) => join(root, 'versions', id ?? 'none', 'src/host/main.ts');

async function supervise() {
  let stopping = false;
  let failures = 0;
  for (;;) {
    const [id, before] = [read('current'), read('previous')];
    let ready = false;
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry(id), 'run'], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      windowsHide: true,
    });
    const stop = () => {
      stopping = true;
      child.kill('SIGTERM');
    };
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, stop);
    let late: NodeJS.Timeout | undefined;
    const within = (ms: number) => {
      clearTimeout(late);
      if (before && !ready) late = setTimeout(() => child.kill('SIGKILL'), ms);
    };
    within(TRIAL_MS);
    child.on('message', (m) => {
      if (m === 'booting') return within(BOOT_MS);
      if (m === 'booted') return within(TRIAL_MS);
      if (m !== 'ready') return;
      ready = true;
      failures = 0;
      clearTimeout(late);
      drop('previous');
    });
    const code = await new Promise<number | null>((done) => {
      child.once('error', () => done(1));
      child.once('exit', (c) => done(c));
    });
    clearTimeout(late);
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.off(s, stop);
    if (stopping || code === 0) return;
    if (code === AGAIN) continue;
    if (before && !ready) {
      write('failed', id ?? '');
      write('current', before);
      drop('previous');
      // Or it could be picked again later, as one that fits the service. An update fetches it again.
      try {
        rmSync(join(root, 'versions', id ?? 'none'), { recursive: true, force: true, maxRetries: 5 });
      } catch {}
      continue;
    }
    await delay(Math.min(60_000, 1000 * 2 ** failures++));
  }
}

// The system may start this before everything is installed, and then has to leave the virtual machine to the installer.
if (process.argv[2] !== 'run') await import(pathToFileURL(entry(read('current'))).href);
else if (read('command')) await supervise();
