// Fixes problems found by checks that the program can fix by itself (D-82). Shared by install.sh, the web page and
// doctor --fix.
// Steps that need root are combined into one, with the system itself asking for the password: we never touch passwords
// and keep no lasting root access.
// The commands only come from what the check just worked out, never from a request of the web page (INV-12).
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { tr } from '../lang/index.ts';

/** How to fix a problem. */
export interface Repair {
  /** What it does, starting with a verb, such as "Install bubblewrap". */
  what: string;
  /** Run with sh. If root is needed, written without sudo. */
  script: string;
  root?: boolean;
  /**
   * On some machines this works without root: tries this as the current account first and only asks for root if it
   * fails.
   */
  first?: string;
  /** Which packages to install with the system's package manager: combined when several steps install some. */
  packages?: string[];
  /** The command shown to people, with sudo where root is needed; derived from script if not given. */
  show?: string;
}

/**
 * How to get root: free, no password needed; dialog, a password window on the desktop; terminal, typed in the terminal
 * running team-harness; none, not available.
 */
export type Access = 'free' | 'dialog' | 'terminal' | 'none';

/** Includes waiting for someone to type the password. */
const TIMEOUT_MS = 20 * 60_000;
const STARTED = '__th_started__';

const has = (program: string) =>
  (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).some((d) => {
    try {
      accessSync(join(d, program), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

/**
 * Where commands installed for the current account go; appended to PATH if missing, so that they are found right after
 * installing.
 */
export function useLocalBin() {
  const bin = join(homedir(), '.local/bin');
  const dirs = (process.env.PATH ?? '').split(delimiter);
  if (existsSync(bin) && !dirs.includes(bin)) process.env.PATH = [...dirs, bin].join(delimiter);
}

const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Installed only for the current account: goes to ~/.local if the global directory is not writable, without root. */
export const npmInstall = (name: string, spec: string): Repair => ({
  what: tr`Install ${name}`,
  show: `npm install -g ${spec}`,
  script: `d="$(npm prefix -g)/lib"; [ -w "$d/node_modules" ] || [ -w "$d" ] || set -- --prefix "$HOME/.local"; npm install -g --no-audit --no-fund "$@" ${spec}`,
});

/**
 * For programs not on npm, uses the official install command, for the current account. Does not count as installed if
 * interrupted.
 */
export const scriptInstall = (name: string, command: string): Repair => ({
  what: tr`Install ${name}`,
  show: command,
  script: `bash -o pipefail -c ${quoted(command)}`,
});

const sudoFree = () => spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore', timeout: 10_000 }).status === 0;

/** How to get root right now. On the command line it is asked in the terminal, without a window. */
export function rootAccess(o: { dialog: boolean }): Access {
  if (has('sudo') && sudoFree()) return 'free';
  const { DISPLAY, WAYLAND_DISPLAY, SSH_CONNECTION } = process.env;
  if (o.dialog && (DISPLAY || WAYLAND_DISPLAY) && !SSH_CONNECTION && has('pkexec')) return 'dialog';
  return has('sudo') && process.stdin.isTTY ? 'terminal' : 'none';
}

/** Combines several parts into one: if one fails the rest still runs, and failures are reported at the end. */
const together = (list: Repair[]) => ['bad=0', ...list.map((r) => `{ ${r.script}; } || bad=1`), 'exit $bad'].join('\n');

/** A command for people that can be copied as it is. Simple ones are written the usual way. */
export function commandOf(list: Repair[]): string {
  const asRoot = (script: string) => (/[&|;>"'\n]/.test(script) ? `sudo sh -c ${quoted(script)}` : `sudo ${script}`);
  const one = (r: Repair) => r.show ?? (r.root ? asRoot(r.script) : r.script);
  return [...new Set(list.map(one))].join(' && ');
}

interface Ran {
  code: number | null;
  out: string;
}

function run(cmd: string, args: string[], started?: () => void): Promise<Ran> {
  return new Promise((resolve, reject) => {
    // sudo opens the terminal to ask for the password and does not go through our pipes.
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS });
    let out = '';
    const take = (c: Buffer) => {
      const before = out;
      out = (out + c).slice(-20_000);
      if (!before.includes(STARTED) && out.includes(STARTED)) started?.();
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out: out.replace(`${STARTED}\n`, '').trim() }));
  });
}

const last = (out: string) => out.split('\n').slice(-6).join('\n');

let asking = false;
/** Waiting for a password in the terminal: Ctrl-C now cancels that and does not close the whole admin console. */
export const askingPassword = () => asking;

async function asRoot(script: string, access: Access, started: () => void): Promise<Ran> {
  const sh = ['/bin/sh', '-c', `echo ${STARTED}\n${script}`];
  if (access === 'dialog') return run('pkexec', sh, started);
  if (access === 'free') return run('sudo', ['-n', ...sh], started);
  asking = true;
  try {
    return await run('sudo', sh, () => {
      asking = false;
      started();
    });
  } finally {
    asking = false;
  }
}

/** It ended before running anything: most likely the authorization was not given. */
function refused(access: Access, { code, out }: Ran): string {
  if (access === 'dialog' && code === 126) return tr`The authorization was canceled.`;
  return tr`Did not get administrator rights. ${last(out)}`;
}

export interface RepairOptions {
  access: Access;
  /** How far it is. While waiting for the password, waiting says what happens after it is typed. */
  say: (step: string, waiting?: string) => void;
}

const WAITING = {
  dialog: tr`Waiting for the system password in the window opened by the system`,
  terminal: tr`Waiting for the system password in the terminal running team-harness`,
};

/** Those that do not need root; returns those that still do, and those that failed. */
async function alone(list: Repair[], say: RepairOptions['say']) {
  const [need, problems]: [Repair[], string[]] = [[], []];
  for (const r of list) {
    const own = r.root ? r.first : r.script;
    if (own) say(r.what);
    const ran = own ? await run('/bin/sh', ['-c', own]) : undefined;
    if (ran?.code === 0) continue;
    if (r.root) need.push(r);
    else problems.push(tr`Not done: ${r.what}. ${last(ran?.out ?? '')}`);
  }
  return { need, problems };
}

/** Does everything that needs root in one go and returns the reason if it failed. */
async function elevated(need: Repair[], { access, say }: RepairOptions): Promise<string | undefined> {
  const what = need.map((r) => r.what).join(tr`; `);
  if (access === 'none')
    return tr`Administrator rights are needed: ${what}. Run this in a terminal: ${commandOf(need)}`;
  if (access !== 'free') say(WAITING[access], what);
  let began = false;
  const ran = await asRoot(together(need), access, () => {
    began = true;
    say(what);
  });
  if (!began) return refused(access, ran);
  return ran.code === 0 ? undefined : tr`Not everything was done (${what}): ${last(ran.out)}`;
}

/**
 * Fixes one after another and throws the reason if something fails. Does not report success: whether it is fixed is
 * decided by checking again.
 */
export async function repair(list: Repair[], o: RepairOptions): Promise<void> {
  const { need, problems } = await alone(list, o.say);
  useLocalBin();
  const why = need.length ? await elevated(need, o) : undefined;
  if (why) problems.push(why);
  if (problems.length) throw new Error(problems.join('\n'));
}
