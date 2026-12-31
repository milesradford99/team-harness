// The result of a check, and the checks whether this machine can run the service: system, Node, programs the sandbox
// needs, and whether the sandbox really starts.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { tr } from '../lang/index.ts';
import { commandOf, type Repair } from './repair.ts';
import { nodeIsEnough } from './versions.ts';

export interface Check {
  /** ok: no problem; warn: works, but good to know; fail: does not run until fixed. */
  level: 'ok' | 'warn' | 'fail';
  text: string;
  /** How to fix it, usually a command to copy. */
  fix?: string;
  /** How the program can fix it by itself (D-82). */
  repair?: Repair;
  /**
   * Where in the admin console to deal with it; the web page shows a button for it instead of the text in fix (D-117).
   */
  at?:
    | 'bot'
    | 'feishu'
    | 'account'
    | 'harness'
    | 'code'
    | 'system'
    | 'login'
    | 'key'
    | 'people'
    | 'service'
    | 'environment';
  /**
   * Which one has the problem: the id of a bot (the first if not given), or the name of an account, system, tool or
   * credential.
   */
  who?: string;
}

/** Something the program can fix by itself: the command shown is exactly what will run. */
export const repairable = (level: Check['level'], text: string, repair: Repair): Check => ({
  level,
  text,
  fix: commandOf([repair]),
  repair,
});

/**
 * Package names of the programs the service needs. newuidmap is for the shared environment, and its package has a
 * different name in each distribution.
 */
const PACKAGES = { git: 'git', bwrap: 'bubblewrap', socat: 'socat', rg: 'ripgrep', newuidmap: 'uidmap' };
type Program = keyof typeof PACKAGES;

/**
 * Known package managers. apt: on a new system an automatic update may be running, so wait for its lock; a broken
 * source does not keep packages in other sources from being installed.
 */
const MANAGERS = [
  {
    command: 'apt-get',
    uidmap: 'uidmap',
    show: (names: string) => `sudo apt-get update && sudo apt-get install -y ${names}`,
    script: (names: string) =>
      `export DEBIAN_FRONTEND=noninteractive; apt-get -q -o DPkg::Lock::Timeout=300 update; apt-get -qy -o DPkg::Lock::Timeout=300 install ${names}`,
  },
  { command: 'dnf', uidmap: 'shadow-utils', script: (names: string) => `dnf install -y ${names}` },
  { command: 'pacman', uidmap: 'shadow', script: (names: string) => `pacman -S --needed --noconfirm ${names}` },
];

const manager = () => MANAGERS.find((m) => existsSync(`/usr/bin/${m.command}`));

/** Installs packages. Impossible to automate without a known package manager. */
function installPackages(packages: string[]): Repair | undefined {
  const names = packages.join(' ');
  const what = tr`Install ${packages.join(tr`, `)}`;
  const { show, script } = manager() ?? {};
  return script && { what, packages, root: true, script: script(names), ...(show ? { show: show(names) } : {}) };
}

/**
 * Combines the packages to install: several checks may each lack some, and the package lists only need updating once.
 */
export function mergeInstalls(list: Repair[]): Repair[] {
  const packages = [...new Set(list.flatMap((r) => r.packages ?? []))];
  const all = packages.length ? installPackages(packages) : undefined;
  return all ? [all, ...list.filter((r) => !r.packages)] : list;
}

/** These programs are missing. If they cannot be installed, only says which ones to install. */
export function installPrograms(level: Check['level'], text: string, programs: Program[]): Check {
  const packages = programs.map((p) => (p === 'newuidmap' ? (manager()?.uidmap ?? 'uidmap') : PACKAGES[p]));
  const repair = installPackages(packages);
  if (repair) return repairable(level, text, repair);
  return { level, text, fix: tr`Use the system's package manager to install ${packages.join(tr`, `)}` };
}

/**
 * The same as engines in package.json. In earlier versions node:sqlite does not accept parameters such as ?1 (fixed in
 * 22.20 and 24.7),
 * and rmSync cannot delete links to directories (fixed in 24.13.1 and 25.4). 23 and 25 are no longer maintained and not
 * supported.
 */
export const NODE_RANGE = '>=22.21 <23 || >=24.14 <25 || >=26';

/** Runs a program: returns undefined on success and the reason on failure. */
function failure(cmd: string, args: string[]): string | undefined {
  try {
    execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 });
    return undefined;
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: Buffer };
    return err.code === 'ENOENT' ? 'ENOENT' : err.stderr?.toString('utf8').trim() || err.message;
  }
}

function node(version: string): Check {
  if (nodeIsEnough(NODE_RANGE, version)) return { level: 'ok', text: `Node ${version}` };
  return {
    level: 'fail',
    text: tr`Node.js ${version} is not supported`,
    fix: tr`Install Node.js 22.21 or a later 22, 24.14 or a later 24, or 26 and later: https://nodejs.org`,
  };
}

const BWRAP_PROFILE = '/etc/apparmor.d/bwrap-userns-restrict';

/**
 * Ubuntu uses AppArmor to restrict user namespaces of ordinary users in two places, and both must be lifted: a system
 * switch since 23.10;
 * and, in newer versions (tested on 26.04), a separate profile for /usr/bin/bwrap, with which the sandbox is created
 * but has no permissions inside, even with the switch off.
 * Returns the steps this machine still needs, which also last across restarts; undefined without such restrictions.
 * The switch comes before the profile: the other way round there would be a moment when bwrap cannot start at all.
 */
export function liftUserns(): Repair | undefined {
  const steps: string[] = [];
  try {
    const file = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
    const conf = '/etc/sysctl.d/60-team-harness.conf';
    if (readFileSync(file, 'utf8').trim() === '1')
      steps.push(`echo kernel.apparmor_restrict_unprivileged_userns=0 > ${conf} && sysctl -q -p ${conf}`);
  } catch {}
  const off = BWRAP_PROFILE.replace('apparmor.d/', 'apparmor.d/disable/');
  // -R fails if the profile is already gone, which is fine; the link is made last, so if it exists the step was
  // completed.
  const gone = `! grep -q '^bwrap ' /sys/kernel/security/apparmor/profiles`;
  if (existsSync(BWRAP_PROFILE) && !existsSync(off))
    steps.push(`{ apparmor_parser -R ${BWRAP_PROFILE} || ${gone}; } && ln -sf ${BWRAP_PROFILE} ${off}`);
  if (!steps.length) return undefined;
  return { what: tr`Lift the system's restriction on user namespaces`, root: true, script: steps.join(' && ') };
}

/**
 * Starts a minimal sandbox the way srt does: with another layer of namespaces inside, and creating Unix sockets
 * forbidden.
 */
function sandbox(): Check {
  const outer = ['--unshare-net', '--unshare-pid', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  const args = [...outer, 'unshare', '--user', '--map-root-user', '--mount', 'true'];
  const reason = failure('bwrap', args);
  if (!reason) return { level: 'ok', text: tr`The sandbox starts normally` };
  const text = tr`The sandbox cannot start: ${reason}`;
  const lift = liftUserns();
  if (lift) return repairable('fail', text, lift);
  const fix = tr`The system does not let ordinary users create sandboxes. Containers such as Docker usually do not support this; install directly on the operating system`;
  return { level: 'fail', text, fix };
}

/**
 * Whether bubblewrap can start a sandbox. Not normally required in direct mode, except for the process guarding the
 * port for computers (INV-18).
 */
export const boxCheck = (): Check =>
  failure('bwrap', ['--version']) === 'ENOENT'
    ? installPrograms('fail', tr`bubblewrap is missing`, ['bwrap'])
    : sandbox();

/**
 * Assigns this account a range of subuids and subgids nobody uses: if it overlapped with another account, each could
 * touch the other's files.
 */
export function assignSubids(): Repair {
  const { username } = userInfo();
  const ends = ['/etc/subuid', '/etc/subgid']
    .flatMap((f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n') : []))
    .map((l) => l.split(':').map(Number))
    .map(([, from = 0, count = 0]) => from + count);
  const from = Math.max(100_000, ...ends.filter(Number.isFinite));
  const range = `${from}-${from + 65_535}`;
  return {
    what: tr`Assign ids for namespaces to the current account`,
    root: true,
    script: `usermod --add-subuids ${range} --add-subgids ${range} ${username}`,
  };
}

/** A proxy is set, but Node will not use it. If NODE_USE_ENV_PROXY is set (even to 0), that is respected. */
const proxyIdle = (env: NodeJS.ProcessEnv) =>
  !!(env.HTTPS_PROXY || env.https_proxy) &&
  !env.NODE_USE_ENV_PROXY &&
  !`${env.NODE_OPTIONS} ${process.execArgv}`.includes('--use-env-proxy');

/** The versions from which Node knows NODE_USE_ENV_PROXY. */
const PROXY_NODE = (version: string) => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);
};

/**
 * The proxy set in the terminal is only used after starting again with these environment variables; undefined if not
 * needed. Requests to this machine do not use the proxy.
 */
export function proxyEnv(env = process.env, node = process.versions.node): Record<string, string> | undefined {
  if (!proxyIdle(env) || !PROXY_NODE(node)) return undefined;
  const name = env.no_proxy ? 'no_proxy' : 'NO_PROXY';
  const skipped = (env[name] ?? '').split(',').filter(Boolean);
  const local = ['localhost', '127.0.0.1', '::1'].filter((h) => !skipped.includes(h));
  return { NODE_USE_ENV_PROXY: '1', [name]: [...skipped, ...local].join(',') };
}

/** The most likely reason when nothing outside can be reached. undefined without this problem. */
export function idleProxy(env = process.env): string | undefined {
  if (!proxyIdle(env)) return undefined;
  return tr`HTTPS_PROXY is set, but Node.js ${process.versions.node} cannot use this proxy; upgrade to 22.21, 24.5 or later`;
}

/** Whether the service stops after logging out: not checked on machines without systemd. */
export function lingering(): Check | undefined {
  const { username } = userInfo();
  const said = spawnSync('loginctl', ['show-user', username, '-p', 'Linger'], { encoding: 'utf8', timeout: 10_000 });
  // Nothing is known about accounts that never logged in, so look at the mark it leaves.
  const on = said.stdout?.trim() === 'Linger=yes' || existsSync(`/var/lib/systemd/linger/${username}`);
  if (said.error || on || !existsSync('/run/systemd/system')) return undefined;
  const command = `loginctl enable-linger ${username}`;
  return repairable('warn', tr`With the current settings the service stops after logging out`, {
    what: tr`Let the service keep running after logging out`,
    root: true,
    script: command,
    first: `loginctl --no-ask-password enable-linger`,
  });
}

/** sandboxed: whether the sandbox is needed; direct mode does not need it (D-63). */
export function checkMachine(
  sandboxed: boolean,
  o = { platform: process.platform as string, node: process.versions.node },
): Check[] {
  const out = [node(o.node)];
  // The only place that asks: everything else relies on Linux.
  if (o.platform !== 'linux') {
    return [
      ...out,
      {
        level: 'fail',
        text: tr`The operating system ${o.platform} is not supported`,
        fix: tr`Team Harness runs on Linux; on another system, install it in a Linux virtual machine`,
      },
    ];
  }
  const needed: Program[] = sandboxed ? ['git', 'bwrap', 'socat', 'rg'] : ['git'];
  const missing = needed.filter((p) => failure(p, [p === 'socat' ? '-V' : '--version']) === 'ENOENT');
  if (missing.length) out.push(installPrograms('fail', tr`Missing: ${missing.join(tr`, `)}`, missing));
  else out.push({ level: 'ok', text: tr`Installed: ${needed.join(tr`, `)}` });
  if (sandboxed) {
    // Without bubblewrap this cannot be tried yet, but the system's restriction is already visible: fix both together,
    // with a single authorization.
    const lift = missing.includes('bwrap') ? liftUserns() : undefined;
    if (lift)
      out.push(
        repairable(
          'fail',
          tr`The system restricts user namespaces of ordinary users, so the sandbox cannot start`,
          lift,
        ),
      );
    else if (!missing.includes('bwrap')) out.push(sandbox());
  }
  const linger = lingering();
  if (linger) out.push(linger);
  return out;
}
