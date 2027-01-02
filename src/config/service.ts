// Starting with the machine: a systemd user service. Needs no root and runs under the service's own system account.
// KillMode=control-group is the last line of cleaning up processes (INV-09): however the service dies, systemd kills
// the runners and sandboxes it started.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { tr } from '../lang/index.ts';
import { fromJournal, type LogLine } from './log.ts';

const NAME = 'team-harness.service';
const unitFile = () => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd/user', NAME);

export interface ServiceOptions {
  /** The command and arguments that start the service. */
  command: string[];
  env: Record<string, string | undefined>;
  /** Which ones to take along besides KEEP (direct.env). */
  keep?: string[];
  /** A file that has the proxy when the service starts, so that it is not taken from the current environment. */
  proxyFile?: string;
}

/**
 * A service has no login shell environment, so these are taken from the current one: finding programs, using the proxy,
 * trusting private CAs.
 */
const KEEP = [
  'PATH',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'NODE_USE_ENV_PROXY',
  'NODE_EXTRA_CA_CERTS',
];

const names = (o: ServiceOptions) => [
  ...new Set([...KEEP.filter((k) => !o.proxyFile || !/^(https?|no)_proxy$/i.test(k)), ...(o.keep ?? [])]),
];

/** Quoting for systemd: % is a placeholder, and $ is expanded in commands. */
const quote = (s: string) => `"${s.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`;

/**
 * The PATH of this terminal may have links that only belong to it (fnm makes one per terminal, gone after a restart),
 * so the directories they point to now are appended.
 * The links themselves stay: those pointing to the current version (go/current) should follow upgrades.
 */
function lastingPath(path: string): string {
  const dirs = path.split(delimiter);
  const targets = dirs.flatMap((d) => (existsSync(d) ? [realpathSync(d)] : []));
  return [...new Set([...dirs, ...targets])].join(delimiter);
}

const keptEnv = (o: ServiceOptions) =>
  names(o).flatMap((k): [string, string][] => {
    const value = o.env[k];
    return value ? [[k, k === 'PATH' ? lastingPath(value) : value]] : [];
  });

/** The environment variables in the installed service file. */
function installedEnv(): Record<string, string> {
  if (!existsSync(unitFile())) return {};
  const text = readFileSync(unitFile(), 'utf8');
  const lines = [...text.matchAll(/^Environment="((?:\\.|[^"\\])*)"$/gm)];
  const plain = lines.map((m) => (m[1] as string).replace(/\\(.)/g, '$1').replaceAll('%%', '%'));
  return Object.fromEntries(plain.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

/**
 * All reminders about environment variables start like this: only these concern the present restart and must be shown.
 */
export const ENV_NOTE = tr`Environment variables:`;

/**
 * Reinstalling or restarting from another terminal often lacks the original proxy and keys. Missing ones keep the value
 * they have in the service instead of being dropped silently;
 * only setting one to empty (`HTTPS_PROXY= team-harness`) removes it. The two spellings of proxy variables count as
 * one, so that old and new are not mixed.
 */
function inheritEnv(o: ServiceOptions): { env: ServiceOptions['env']; notes: string[] } {
  const old = installedEnv();
  const env = { ...o.env };
  const given = new Set(Object.keys(o.env).flatMap((k) => (o.env[k] === undefined ? [] : [k.toUpperCase()])));
  const reused = names(o).filter((k) => old[k] && !given.has(k.toUpperCase()));
  for (const k of reused) env[k] = old[k];
  if (old.PATH && env.PATH) {
    const more = old.PATH.split(delimiter).filter((d) => existsSync(d));
    env.PATH = [...new Set([...env.PATH.split(delimiter), ...more])].join(delimiter);
  }
  const lost = (o.keep ?? []).filter((k) => !env[k]);
  const list = (v: string[]) => v.join(tr`, `);
  return {
    env,
    notes: [
      ...(reused.length
        ? [tr`${ENV_NOTE} ${list(reused)} kept the value from the service, since the current terminal does not set it.`]
        : []),
      ...(lost.length
        ? [
            tr`${ENV_NOTE} ${list(lost)} is not set, so the agent may not work. Set it and run team-harness service install in the same terminal.`,
          ]
        : []),
    ],
  };
}

/** Does something with the command of another version and returns what it said. */
export const runNode = (args: string[]) => run(process.execPath, ...args);

/** The command to start next: the arguments for node, and what to add to the original environment variables. */
interface Next {
  args: string[];
  env: Record<string, string>;
}

/** Tells the started side that the process above will go on to start the command it hands back. */
const RELAY = 'TH_RELAY';
let relayed = false;

/**
 * Hands the terminal to another command, waits for it to exit and returns the exit code. Ctrl-C reaches it at the same
 * time, so this side only waits.
 * If this side is killed, the other notices from the broken channel and exits too (followParent), so no unattended
 * service stays behind (INV-09).
 * If this process was started this way itself, it hands the command back up and exits: however often versions change,
 * there is only the topmost process and the current one.
 */
export async function handOver(args: string[], env: Record<string, string>): Promise<number> {
  if (relayed) {
    await new Promise((sent) => process.send?.({ args, env } satisfies Next, sent));
    return 0;
  }
  let child: ChildProcess;
  process.on('SIGINT', () => {});
  for (const s of ['SIGTERM', 'SIGHUP'] as const) process.on(s, () => child.kill(s));
  const start = (now: Next) =>
    new Promise<number>((resolve, reject) => {
      let next: Next | undefined;
      child = spawn(process.execPath, now.args, {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        env: { ...process.env, ...env, ...now.env, [RELAY]: '1' },
      });
      child.once('message', (m) => {
        next = m as Next;
      });
      child.once('error', reject);
      // close comes only after everything in the channel was received, while exit may come before the last message.
      child.once('close', (code) => resolve(next ? start(next) : (code ?? 1)));
    });
  return start({ args, env });
}

/** The side started by handOver: exits when the process above is gone. The channel does not keep the process alive. */
export function followParent() {
  relayed = process.env[RELAY] !== undefined && process.channel !== undefined;
  delete process.env[RELAY];
  if (!process.channel) return;
  process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
  process.channel.unref();
}

/** The command for viewing the log. */
export const LOG_COMMAND = 'journalctl --user -u team-harness -n 50 -f';

/**
 * The last entries of the log, oldest first; empty if there is none or it cannot be read. since: only errors and
 * warnings written after this moment, in milliseconds.
 */
export function recentLog(lines: number, since?: number): LogLine[] {
  const from = since === undefined ? [] : ['--since', `@${Math.floor(since / 1000)}`, '-p', 'warning'];
  const last = ['-n', String(lines), ...from];
  const only = ['--no-pager', '-o', 'json', '--output-fields=MESSAGE,PRIORITY'];
  try {
    return fromJournal(run('journalctl', '--user', '-u', 'team-harness', ...last, ...only));
  } catch {
    return [];
  }
}

export function serviceUnit(o: ServiceOptions): string {
  const env = keptEnv(o).map(([k, v]) => `Environment=${quote(`${k}=${v}`)}`);
  if (o.proxyFile) env.push(`EnvironmentFile=-${o.proxyFile}`);
  return `[Unit]
Description=team-harness

[Service]
ExecStart=${o.command.map((c) => quote(c).replaceAll('$', '$$$$')).join(' ')}
${env.join('\n')}
Restart=always
RestartSec=5
# Exit code 2 means the settings are wrong; do not retry.
RestartPreventExitStatus=2
# 143 is a normal exit after a stop signal.
SuccessExitStatus=143
KillMode=control-group
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}

function run(cmd: string, ...args: string[]): string {
  const { uid } = userInfo();
  // Often missing in shells entered through su or sudo, where systemctl then cannot find its own user instance.
  const env = { XDG_RUNTIME_DIR: `/run/user/${uid}`, ...process.env };
  try {
    return execFileSync(cmd, args, {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch (e) {
    const err = e as Error & { stderr?: string; stdout?: string };
    throw new Error(err.stderr?.trim() || err.stdout?.trim() || err.message);
  }
}

const systemctl = (...args: string[]) => run('systemctl', '--user', ...args);

/**
 * Writes the service file, readable only by its owner: proxy addresses may contain passwords and direct.env may contain
 * keys.
 */
function writeUnit(content: string) {
  const file = unitFile();
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  writeFileSync(file, content, { mode: 0o600 });
}

const NO_SYSTEMD = tr`Cannot install the system service: this system has no usable systemd user services, which is common in containers, WSL without systemd, and accounts entered through su. You can run team-harness start in a terminal instead; the service then stops when the terminal is closed.`;

/** Writes and starts the service. Returns reminders for people; throws if it does not work. */
export function installService(given: ServiceOptions): string[] {
  const { env, notes } = inheritEnv(given);
  const o = { ...given, env };
  // First make sure there is a user instance, so that nothing half installed stays behind.
  try {
    systemctl('show-environment');
  } catch (e) {
    throw new Error(tr`${NO_SYSTEMD} The system returned: ${(e as Error).message}`);
  }
  writeUnit(serviceUnit(o));
  systemctl('daemon-reload');
  systemctl('enable', NAME);
  systemctl('restart', NAME);
  const user = userInfo().username;
  try {
    run('loginctl', 'enable-linger', user);
    return notes;
  } catch {
    return [
      tr`With the current settings the service stops after logging out. To keep it running, run: team-harness doctor --fix`,
      ...notes,
    ];
  }
}

/** Whether the service runs from this directory. */
export const serviceUses = (dir: string) =>
  existsSync(unitFile()) && readFileSync(unitFile(), 'utf8').includes(`${dir}/`);

export function removeService(): boolean {
  if (!existsSync(unitFile())) return false;
  systemctl('disable', '--now', NAME);
  rmSync(unitFile());
  systemctl('daemon-reload');
  return true;
}

/**
 * undefined if it is not installed; active if it is running, otherwise the state the system reports, such as failed.
 */
export function serviceStatus(): string | undefined {
  if (!existsSync(unitFile())) return undefined;
  // is-active has a non-zero exit code when it is not running; the state is on standard output.
  try {
    return systemctl('is-active', NAME);
  } catch (e) {
    return (e as Error).message;
  }
}
