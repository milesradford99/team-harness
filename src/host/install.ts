// Installs Team Harness on a Mac or on Windows (D-122): `node src/host/install.ts <where the command goes>`, run by
// install.sh or install.ps1, which has checked the computer and downloaded Node.js. Lima, the program outside, the
// virtual machine, and in there the same install.sh as on Linux. Running it again upgrades, or goes on where it stopped.
import './language.ts';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tr } from '../lang/index.ts';
import { ask, hold } from './control.ts';
import { piped, within } from './files.ts';
import { move, note, ROOT, setNote } from './home.ts';
import { origin, PACKAGE } from './package.ts';
import { autostart, ENDS_AT_LOGOUT, INSTALLER, limactl, limaFile, proxyEnv, putCommand, vmSize } from './system.ts';
import { install, use } from './versions.ts';
import { Vm } from './vm.ts';
import { Way } from './way.ts';

const run = promisify(execFile);
const TREE = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const LONG_MS = 60 * 60_000;

const step = (text: string) => console.log(`  ${text}`);

async function lima(env: NodeJS.ProcessEnv) {
  if (existsSync(join(ROOT, 'lima'))) return;
  const { url, sha256 } = limaFile();
  step(tr`Downloading Lima, which runs the virtual machine (50 MB)`);
  const file = join(ROOT, 'lima.download');
  await run('curl', ['-fsSL', '--retry', '3', '-o', file, url], { env, timeout: LONG_MS });
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  if (hash.digest('hex') !== sha256) {
    rmSync(file);
    throw new Error(tr`The checksum of Lima is wrong. Try again later.`);
  }
  // Only a complete one gets the name.
  const next = join(ROOT, 'lima.next');
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next);
  await run('tar', ['-xf', file, '-C', next]);
  move(next, join(ROOT, 'lima'));
  rmSync(file);
}

/** The program outside, and where it gets updates from: the same place as this source. */
async function outside(env: NodeJS.ProcessEnv): Promise<string> {
  const git = (dir: string, ...args: string[]) =>
    run('git', ['-C', dir, ...args], { env }).then((r) => r.stdout.trim());
  setNote('source', PACKAGE && origin(PACKAGE));
  const from =
    !PACKAGE && existsSync(join(TREE, '.git')) ? await git(TREE, 'remote', 'get-url', 'origin').catch(() => '') : '';
  const repo = join(ROOT, 'source.git');
  if (!from) rmSync(repo, { recursive: true, force: true });
  else {
    mkdirSync(repo, { recursive: true, mode: 0o700 });
    await git(repo, 'init', '-q', '--bare');
    await git(repo, 'config', 'remote.origin.url', from);
  }
  const id = install(TREE);
  copyFileSync(join(ROOT, 'versions', id, 'src/host/launch.ts'), join(ROOT, 'launch.ts.next'));
  renameSync(join(ROOT, 'launch.ts.next'), join(ROOT, 'launch.ts'));
  if (id === note('current')) return id;
  use(id);
  await ask('switch');
  return id;
}

async function inside(vm: Vm) {
  await within(vm, async (dir) => {
    const skip = ['node_modules', 'dist', '.th-data'].map((d) => `--exclude=./${d}`);
    const tar = spawn('tar', ['-cf', '-', '--no-xattrs', ...skip, '-C', TREE, '.'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      // Without it, macOS adds a file with its own notes for each one.
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    await piped(vm, ['tar', '-xf', '-', '-C', dir], tar.stdout);
    const language = `TEAM_HARNESS_LANGUAGE=${process.env.TEAM_HARNESS_LANGUAGE}`;
    await vm.service(['env', language, 'bash', `${dir}/install.sh`, '--no-start'], { ms: LONG_MS });
  });
}

/**
 * Waits for this version of the program that stays running: it takes over from another one, which still answers for a
 * moment, or the system starts it. It has prepared the virtual machine once it reaches the service.
 */
async function up(id: string) {
  let silent = Date.now();
  for (const end = Date.now() + 60_000; Date.now() < end && Date.now() - silent < 15_000; await delay(300)) {
    const s = await ask('status');
    if (s) silent = Date.now();
    if (s?.version === id && (s.service || s.problem)) return;
  }
}

async function main(prefix: string) {
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  const proxy = await proxyEnv();
  await lima({ ...process.env, ...proxy });
  let running = (await ask('status')) !== undefined;
  const id = await outside({ ...process.env, ...proxy });
  if (running) {
    await up(id);
    running = (await ask('status')) !== undefined;
  }
  // The way out for the virtual machine, which the program that stays running provides otherwise.
  const way = running ? undefined : new Way({ proxy: proxyEnv });
  await way?.listen();
  // Installing in the virtual machine takes minutes, in which it should not be restarted.
  hold();
  const vm = new Vm({ limactl: limactl(), home: join(ROOT, 'vm') });
  // Interrupted while creating it: what is there may not start, and has no data yet.
  if (note('creating') && (await vm.status())) await vm.remove();
  if ((await vm.status()) === undefined) {
    const size = vmSize();
    step(
      tr`Creating the virtual machine with up to ${size.memory} GB of memory (downloads 250 MB, takes a few minutes)`,
    );
    setNote('creating', 'yes');
    await vm.create(join(ROOT, 'versions', id, 'src/host/vm.yaml'), size);
    setNote('creating', undefined);
  } else if (!(await vm.running())) {
    step(tr`Starting the virtual machine`);
    await vm.start();
  }
  step(tr`Installing Team Harness in the virtual machine (downloads up to 350 MB, takes a few minutes)`);
  await inside(vm);
  await way?.close();
  setNote('command', putCommand(prefix));
  let started = false;
  const registered = await autostart(() => {
    step(tr`Setting it to start with this computer, also before anyone logs in. The system asks for your password`);
    started = true;
  });
  // If it was set up before, the system does not start it now.
  if (registered && started) await up(id);
  // Nobody but this command has started the virtual machine.
  if (ENDS_AT_LOGOUT && registered && !running) await vm.stop();
  // Starts it if the system has not, and waits until it reaches the service.
  await run(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'launch.ts'), 'vm', 'start']);
  if (registered) return;
  console.log(
    `  ! ${tr`It will not start by itself after this computer restarts; use team-harness vm start then. To set this up, run ${INSTALLER} again`}`,
  );
}

const [prefix] = process.argv.slice(2);
try {
  if (!prefix) throw new Error('Usage: node src/host/install.ts <where the command goes>');
  await main(prefix);
  process.exit(0);
} catch (e) {
  console.error(`  ✗ ${(e as Error).message}`);
  console.error(`    ${tr`Run ${INSTALLER} again to go on from here; nothing has to be removed first.`}`);
  process.exit(1);
}
