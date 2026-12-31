// The team-harness command on a Mac or Windows computer (D-122), started by launch.ts. `team-harness vm …` is about the
// virtual machine; everything else is the same command inside.
import './language.ts';
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import { ask, hold, type Status } from './control.ts';
import { withFiles } from './files.ts';
import { note, ROOT } from './home.ts';
import { Resident } from './resident.ts';
import { limactl, openBrowser, proxyEnv, startBySystem } from './system.ts';
import { takeOut } from './terminal.ts';
import { uninstall } from './uninstall.ts';
import { fetchLatest, use } from './versions.ts';
import { Vm } from './vm.ts';

const HELP = tr`The virtual machine Team Harness runs in on this computer

Usage:
  team-harness vm              show whether it runs and which ports are open
  team-harness vm start        start it
  team-harness vm stop         shut it down; the bot does not answer until it is started again
  team-harness vm update       update the program on this computer; "Update" in the admin console does this too
  team-harness vm update <branch>  use the program of a branch, before trying that branch out in the admin console
  team-harness vm uninstall    make a backup in the home directory, then delete everything after asking; without
                               a backup: --no-backup

All other commands are passed on to the service in the virtual machine.`;

const START_MS = 20 * 60_000;
/** How long what the system says it has started has to answer before it is started from here. */
const TRUST_MS = Number(process.env.TH_HOST_TRUST_MS ?? 5000);

const theVm = () => new Vm({ limactl: limactl(), home: join(ROOT, 'vm') });

function told(s: Status | undefined): string {
  if (!s) return tr`It is not running. To start it: team-harness vm start`;
  const open = s.ports.map(({ address, port, error }) => `  ${address}:${port}${error ? `  ${error}` : ''}`);
  return [
    tr`Virtual machine: ${s.vm === 'Running' ? tr`up` : (s.vm ?? tr`unknown`)}`,
    ...(s.memory ? [tr`Memory in use on this computer: ${(s.memory / 1024 ** 3).toFixed(1)} GB`] : []),
    tr`Service: ${s.service ? tr`answers` : tr`does not answer yet`}`,
    ...(open.length ? [tr`Open to the internal network:`, ...open] : [tr`Nothing is open to the internal network.`]),
    ...(s.problem ? [tr`Problem: ${s.problem}`] : []),
    tr`Version: ${s.version ?? '–'}`,
  ].join('\n');
}

async function start(): Promise<string> {
  const args = ['--disable-warning=ExperimentalWarning', join(ROOT, 'launch.ts'), 'run'];
  // One that was just stopped may still answer for a moment, so whether one is needed is looked at every time.
  let asked = false;
  for (let [end, next] = [Date.now() + START_MS, 0]; Date.now() < end; await delay(500)) {
    const s = await ask('status');
    if (s?.service || s?.problem) return told(s);
    if (s || Date.now() < next) continue;
    next = Date.now() + 10_000;
    // The system says it has started it even when it then fails.
    const system = !asked && (await startBySystem());
    asked = true;
    if (system) {
      next = Date.now() + TRUST_MS;
      continue;
    }
    let log: number;
    try {
      log = openSync(join(ROOT, 'host.log'), 'a');
    } catch (e) {
      // On Windows, the one the system has started keeps the log to itself, so it is there and only not ready yet.
      if ((e as NodeJS.ErrnoException).code === 'EBUSY') continue;
      throw e;
    }
    // It goes by the settings of the system, which may change while it runs; the proxy of this terminal stays the same.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^https?_proxy$/i.test(name)));
    spawn(process.execPath, args, { env, detached: true, stdio: ['ignore', log, log], windowsHide: true }).unref();
  }
  throw new Error(tr`It did not start. See the log ${join(ROOT, 'host.log')}`);
}

async function stop(): Promise<string> {
  const vm = theVm();
  // While it switches to another version, nobody answers for a moment.
  for (let n = 0; n < 10; n++) {
    if (await ask('stop')) {
      // It still answers for a moment, which would look as if it was running to whoever comes next.
      for (let i = 0; i < 20 && (await ask('status')); i++) await delay(100);
      return tr`Stopped.`;
    }
    if (!(await vm.running())) return tr`It is not running.`;
    await delay(500);
  }
  await vm.stop();
  return tr`Stopped.`;
}

async function vmCommand(what: string | undefined, ...rest: string[]): Promise<string> {
  if (!what || what === 'status') return told(await ask('status'));
  if (what === 'start') return start();
  if (what === 'stop') return stop();
  if (what === 'update') {
    const [branch] = rest;
    const before = note('current');
    const next = await fetchLatest({ ...process.env, ...(await proxyEnv()) }, branch);
    if (next === before) return tr`The program on this computer is already this version.`;
    use(next);
    await ask('switch');
    return tr`Switched to version ${next}. If it does not reach the service within a minute, the one before comes back.`;
  }
  if (what === 'uninstall') return uninstall(theVm(), rest);
  return HELP;
}

/** Runs it in this terminal. The admin console is opened in the browser here, since there is none inside. */
async function pass(vm: Vm, words: string[]): Promise<number> {
  const web = !words[0] || words[0] === 'web' || words[0] === 'init' || words[0].startsWith('-');
  const tty = process.stdin.isTTY === true;
  const command = [...(web ? ['env', 'TH_OPEN=1'] : []), 'team-harness', ...words];
  const child = vm.spawn(vm.asService(command, tty), ['inherit', web ? 'pipe' : 'inherit', 'inherit']);
  child.stdout?.on(
    'data',
    takeOut((text) => process.stdout.write(text), openBrowser),
  );
  // Ctrl-C is for the command inside.
  process.on('SIGINT', () => {});
  return new Promise((done, failed) => child.once('error', failed).once('close', (code) => done(code ?? 1)));
}

async function main(): Promise<number> {
  const words = process.argv.slice(2);
  if (words[0] === 'run') {
    await new Resident(theVm(), proxyEnv).run();
    return 0;
  }
  if (words[0] === 'vm') {
    console.log(
      words.includes('--help') || words.includes('-h')
        ? HELP
        : await vmCommand(...(words.slice(1) as [string?, ...string[]])),
    );
    return 0;
  }
  const vm = theVm();
  if (!(await vm.running()))
    throw new Error(tr`The virtual machine is not running. To start it: team-harness vm start`);
  hold();
  return (await withFiles(vm, words, (w) => pass(vm, w), console.log)) ?? pass(vm, words);
}

try {
  const code = await main();
  // `run` goes on until it leaves by itself.
  if (process.argv[2] !== 'run') process.exitCode = code;
} catch (e) {
  console.error(tr`Error: ${(e as Error).message}`);
  process.exit(1);
}
