// Using commands of the team's shared environment in direct mode (D-86): the agent stays on the machine. Each command
// installed by the team's script has a stub of the same name, and running it runs the command in the thread's own
// layer.
// - If both have a command, the team's is used. For basic commands that come with the platform (git, curl, bash and so
//   on) the machine's is used, and the team's only if the machine has none.
// - When a team program needs a command only the machine has (such as docker), it is passed back and runs on the
//   machine.
// - The same stub path means the same command inside and outside, so a virtual environment made with the team's Python
//   also works directly on the machine.
import { spawn } from 'node:child_process';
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
import { homedir, userInfo } from 'node:os';
import { delimiter, isAbsolute, join, sep } from 'node:path';
import { tr } from '../lang/index.ts';
import type { SessionPaths } from './session-dir.ts';
import { BASE_FILE } from './snapshot-scripts.ts';
import { overlayDirs, overlayLaunch } from './snapshot-view.ts';
import { loginEnv } from './snapshots.ts';
import { outScript, rootScript, runScript, SYSTEM, sudoScript } from './team-scripts.ts';
import { onPath } from './toolchains.ts';

/**
 * Text appended to the system prompt in direct mode. The agent cannot tell from the outside that a command runs in
 * another system: the same file in /etc reads differently through python3 and through cat. No path of the session in
 * it (D-121).
 */
export const TEAM_GUIDE = [
  '# This machine',
  '',
  "You run directly on this machine. Commands that `which` finds in a directory ending in `team/bin`, usually python3, node and others the team installed, run in the team's shared environment instead, in a copy for this thread alone.",
  'They see the same working directory, home directory and /tmp as you, but their /usr, /etc, /var and /opt are those of the shared environment. A system file can therefore read differently through python3 than through cat, and what they install there is not installed on this machine.',
  "To inspect or change this machine's own system, use its own commands: `which -a <command>` lists every version, and the full path, such as /usr/bin/python3, runs the machine's.",
].join('\n');

/** Passed to the runner with init. */
export interface TeamCommands {
  /** The stubs are in this directory. */
  bin: string;
  /** The platform's commands are in this directory. */
  own: string;
  /**
   * The process that stacks the thread's layer and keeps it there: prints a line when ready and exits when its standard
   * input closes.
   */
  hold: string[];
  /** Its process ID is written here. */
  holder: string;
}

/** For variables of a login that say who is using it, the machine's own count. */
const MINE = /^(HOME|USER|LOGNAME|SHELL|PWD|OLDPWD|SHLVL|PATH|_)$|proxy$/i;

const names = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
const within = (dir: string, path: string) => path === dir || path.startsWith(`${dir}${sep}`);

/**
 * Directories brought in from the machine: all top-level directories other than system ones, plus the home, session and
 * working directories, which may be inside a system directory.
 */
function shared(wanted: string[]): string[] {
  const own = [...SYSTEM, 'dev', 'proc', 'sys', 'snap', 'lost+found', '.th'];
  const tops = readdirSync('/', { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() && !own.includes(e.name) ? [`/${e.name}`] : [],
  );
  for (const d of wanted) if (!tops.some((x) => within(x, d))) tops.push(d);
  return tops;
}

/**
 * In the snapshot this user is called agent and the home directory is /root. Change that to the machine's, so that
 * programs like ssh that find the home directory this way get it right. Written once, only if the thread has not
 * changed it.
 */
function sameUser(snapshot: string, upper: string) {
  const file = join(upper, 'etc/passwd');
  if (existsSync(file)) return;
  const { uid, gid, username } = userInfo();
  const others = readFileSync(join(snapshot, 'etc/passwd'), 'utf8')
    .split('\n')
    .filter((l) => l && l.split(':')[2] !== String(uid) && l.split(':')[0] !== username);
  mkdirSync(join(upper, 'etc'), { recursive: true });
  writeFileSync(file, `${[...others, `${username}:x:${uid}:${gid}::${homedir()}:/bin/bash`].join('\n')}\n`);
}

/** The platform's commands (th and so on) still come first, then the team's, then the machine's. */
export const withTeam = (path: string | undefined, { bin, own }: TeamCommands) =>
  [own, bin, ...(path ?? '').split(delimiter).filter((d) => d !== own)].join(delimiter);

/**
 * Stacks it in the runner and keeps it there. If that fails, nothing is passed over and the agent uses the machine's
 * commands as usual.
 */
export async function holdTeam({ hold: [command = '', ...args], holder }: TeamCommands): Promise<boolean> {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('error', (e) => console.error(tr`Cannot use the team's commands:`, e));
  child.stdin.on('error', () => {});
  const ready = await new Promise<boolean>((done) => {
    child.stdout.once('data', () => done(true));
    child.once('close', () => done(false));
  });
  if (!ready) return false;
  // It does not keep the runner from exiting; once the runner is gone, its standard input closes too.
  child.unref();
  writeFileSync(holder, String(child.pid));
  return true;
}

/**
 * Which commands the team environment has and where: those in the snapshot, plus those this thread installed itself,
 * minus those it deleted.
 */
function installed(login: string[], snapshot: string, upper: string): Map<string, string> {
  const team = new Map<string, string>();
  for (const d of login.toReversed()) {
    for (const n of names(join(snapshot, d))) team.set(n, d);
    for (const n of names(join(upper, d))) {
      // overlayfs marks something as deleted with a character device.
      if (!lstatSync(join(upper, d, n)).isCharacterDevice()) team.set(n, d);
      else if (team.get(n) === d) team.delete(n);
    }
  }
  return team;
}

/** Placed again every turn, since commands may have been installed on or removed from the machine. */
export function placeTeamCommands(p: SessionPaths, snapshot: string, cwd: string, trust?: string): TeamCommands {
  const { PATH = '/usr/local/bin:/usr/bin:/bin', ...rest } = loginEnv(snapshot);
  const login = PATH.split(delimiter).filter(isAbsolute);
  const env = Object.fromEntries(Object.entries(rest).filter(([k]) => !MINE.test(k) && /^\w+$/.test(k)));
  const { root, upper } = overlayDirs(p.root);
  const team = installed(login, snapshot, upper);
  const machine = process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const own = new Set(machine.split(delimiter).flatMap((d) => (isAbsolute(d) ? names(d) : [])));
  // Snapshots installed earlier did not note which commands come with the platform: use the machine's for everything it
  // has.
  const base = names(join(snapshot, BASE_FILE, '..')).includes('base')
    ? readFileSync(join(snapshot, BASE_FILE), 'utf8').split('\n')
    : [...team.keys()];
  // sudo has a script of its own.
  const skip = ['sudo', ...new Set(base)].filter((n) => own.has(n) || n === 'sudo');

  const at = join(p.root, 'team');
  rmSync(at, { recursive: true, force: true });
  for (const d of ['bin', 'in', 'back']) mkdirSync(join(at, d), { recursive: true });
  const kept = new Set(skip);
  for (const [name, dir] of team) {
    if (kept.has(name)) continue;
    symlinkSync(within('/root', dir) ? '../run-root' : '../run', join(at, 'bin', name));
    if (/^python[\d.]*$/.test(name)) symlinkSync(join(dir, name), join(at, 'in', name));
  }
  for (const name of own) if (!team.has(name)) symlinkSync('../out', join(at, 'back', name));

  sameUser(snapshot, upper);
  const binds = shared([homedir(), p.root, cwd]);
  const files = ['/etc/resolv.conf', '/etc/hosts', '/etc/gitconfig'].filter((f) => existsSync(f));
  const script = (name: string, text: string) => writeFileSync(join(at, name), text, { mode: 0o755 });
  script('run', runScript({ at, root, upper, login, env, binds, files, skip, machine, trust }));
  script('run-root', rootScript(at));
  script('out', outScript(at, machine, userInfo()));
  if (team.has('sudo')) script('bin/sudo', sudoScript(at, onPath('sudo')));
  const hold = overlayLaunch(p.root, snapshot, ['sh', '-c', 'echo ready; exec cat >/dev/null']);
  return { bin: join(at, 'bin'), own: p.bin, hold, holder: join(at, 'holder') };
}
