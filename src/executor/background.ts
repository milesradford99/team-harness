// How background tasks run (D-102): each is a systemd user unit, so restarts and crashes of the service do not affect
// it. systemd stops it when its time is up, together with its descendants. Like agents in direct mode it uses this
// machine's environment, without a sandbox. Command, environment and log are in <data directory>/bg/<key>/, readable
// only by the service's account.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { connect } from 'node:net';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { BackgroundJobs, BackgroundState } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { onPath } from './toolchains.ts';
import { machineEnv } from './turn-env.ts';

/** Earlier versions have not been tried (docs/evidence.md). */
const MIN_SYSTEMD = 249;
/** Keeps the disk from filling up. An estimate, not measured; beyond this only the end is kept. */
const MAX_LOG = 200 * 1024 * 1024;
const KEPT_LOG = 10 * 1024 * 1024;
/** At most this many lines and bytes of the log are told to the agent; it reads the full log from the file itself. */
const TAIL_LINES = 40;
const TAIL_BYTES = 4000;
/** Days to keep the log after the end. */
const KEEP_MS = 7 * 24 * 3600_000;
const CONNECT_MS = 500;

const run = promisify(execFile);
// Often missing in a shell entered with su or sudo, and then the user's systemd instance cannot be found.
const runtimeDir = () => process.env.XDG_RUNTIME_DIR ?? `/run/user/${userInfo().uid}`;

async function sh(command: string, args: string[]): Promise<string> {
  const env = { ...process.env, XDG_RUNTIME_DIR: runtimeDir() };
  try {
    return (await run(command, args, { env, timeout: 60_000 })).stdout.trim();
  } catch (e) {
    throw new Error((e as { stderr?: string }).stderr?.trim() || (e as Error).message);
  }
}
const systemctl = (...args: string[]) => sh('systemctl', ['--user', ...args]);

/** Why it cannot be used on this machine; undefined if it can. */
export async function backgroundProblem(): Promise<string | undefined> {
  try {
    const version = Number.parseInt(await systemctl('show', '--property=Version', '--value'), 10);
    return version >= MIN_SYSTEMD
      ? undefined
      : tr`systemd is too old (${version}); version ${MIN_SYSTEMD} or later is required`;
  } catch {
    return tr`No systemd user service is available on this system`;
  }
}

/** The name contains an ID of this installation: several on one machine neither see nor stop each other's. */
const prefixOf = (dataDir: string) =>
  `th-${createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 10)}-bg-`;

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** These describe the service itself and are not passed on. */
const NOT_ITS =
  /^(NOTIFY_SOCKET|INVOCATION_ID|JOURNAL_STREAM|LISTEN_\w+|WATCHDOG_\w+|MAINPID|SYSTEMD_EXEC_PID|TH_\w+)$/;

/**
 * The environment goes into a file only this account can read: anyone can see unit properties and process arguments.
 */
function script(dir: string, command: string): string {
  const env = Object.entries(machineEnv()).filter(([k]) => /^[A-Za-z_]\w*$/.test(k) && !NOT_ITS.test(k));
  const shell = onPath('bash') ?? '/bin/sh';
  writeFileSync(join(dir, 'command.sh'), `${command}\n`, { mode: 0o600 });
  return `${env.map(([k, v]) => `export ${k}=${quote(v)}`).join('\n')}
exec ${quote(shell)} ${quote(join(dir, 'command.sh'))}
`;
}

/**
 * An automatic restart starts the time limit over, so every start first checks whether time is up. If the service is
 * not running, it can take up to twice as long.
 */
const startScript = (dir: string, until: number) => `rm -f ${quote(join(dir, 'result'))}
: > ${quote(join(dir, 'began'))}
[ "$(date +%s)" -lt ${Math.floor(until / 1000)} ] || exit 0
exec env -i /bin/sh ${quote(join(dir, 'env.sh'))}
`;

/**
 * systemd also stops it properly on shutdown and reboot: that is an interruption, not an end of its own, so no result
 * is left.
 */
const stopScript = (dir: string) => `umask 077
[ "$(systemctl --user is-system-running)" = stopping ] && exit 0
echo "$SERVICE_RESULT $EXIT_CODE $EXIT_STATUS" > ${quote(join(dir, 'result'))}
`;

function endOf(dir: string): BackgroundState {
  let text: string;
  try {
    text = readFileSync(join(dir, 'result'), 'utf8');
  } catch {
    return { state: 'gone' };
  }
  const [result = '', how = '', code = ''] = text.trim().split(' ');
  if (result === 'timeout') return { state: 'ended', how: 'timeout' };
  return { state: 'ended', how: how === 'exited' ? 'exit' : 'signal', ...(code ? { code } : {}) };
}

/** Reads this many bytes from the end. */
function tailOf(file: string, bytes: number): Buffer {
  const fd = openSync(file, 'r');
  try {
    const { size } = fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, bytes));
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, size - buffer.length));
  } finally {
    closeSync(fd);
  }
}

/** Keeps only the end of a log that has grown too large. The program appends, so it carries on after what is left. */
export function trimLog(file: string, max = MAX_LOG, kept = KEPT_LOG) {
  if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) <= max) return;
  const tail = tailOf(file, kept);
  const fd = openSync(file, 'a');
  try {
    ftruncateSync(fd, 0);
    writeSync(fd, tr`(The log was too large. Earlier content has been deleted.)\n`);
    writeSync(fd, tail);
  } finally {
    closeSync(fd);
  }
}

/**
 * The last lines of the log, reading at most this many bytes, without colors and other control characters; empty if
 * there is no log yet.
 */
export function logTail(file: string, lines: number, bytes: number): string {
  const text = existsSync(file) ? stripVTControlCharacters(tailOf(file, bytes).toString('utf8')) : '';
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

const answers = (host: string, port: number) =>
  new Promise<boolean>((done) => {
    const s = connect({ host, port, timeout: CONNECT_MS });
    const end = (ok: boolean) => {
      s.destroy();
      done(ok);
    };
    s.on('connect', () => end(true))
      .on('error', () => end(false))
      .on('timeout', () => end(false));
  });

const urlOf = (host: string, port: number) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

/** A changed time limit goes here. It is deleted when the task ends or is stopped, and is gone after a reboot. */
const limitDir = (unit: string) => join(runtimeDir(), 'systemd/user', `${unit}.d`);

/**
 * The time limit of a running unit cannot be changed, so write another copy and have systemd reload it; the process is
 * not interrupted. The limit counts from the start.
 */
async function relimit(unit: string, until: number) {
  const entered = await systemctl('show', '--property=ActiveEnterTimestampMonotonic', '--value', unit);
  const ran = Number(process.hrtime.bigint()) / 1e9 - Number(entered) / 1e6;
  const seconds = Math.max(1, Math.ceil(ran + (until - Date.now()) / 1000));
  mkdirSync(limitDir(unit), { recursive: true });
  writeFileSync(join(limitDir(unit), 'limit.conf'), `[Service]\nRuntimeMaxSec=${seconds}\n`);
  await systemctl('daemon-reload');
}

/** How colleagues reach a port of this machine. */
export interface Reach {
  /** The private addresses of this machine; the first one that answers is preferred. */
  probe: string[];
  /** The address to show instead of the one that answered. Present but undefined: nobody can reach it at the moment. */
  show?: string | undefined;
}

async function addressOf(port: number, { probe, ...o }: Reach) {
  const near = 'show' in o && !o.show ? [] : probe;
  const all = [...near, '127.0.0.1', '::1'];
  const open = await Promise.all(all.map((host) => answers(host, port)));
  const at = open.indexOf(true);
  if (at < 0) return undefined;
  const inside = at < near.length;
  return { url: urlOf((inside && o.show) || (all[at] as string), port), inside };
}

export function openBackground(dataDir: string, reach: () => Reach): BackgroundJobs {
  const prefix = prefixOf(dataDir);
  const root = join(dataDir, 'bg');
  const dirOf = (key: string) => {
    if (!/^[a-z0-9]{1,32}$/i.test(key)) throw new Error(tr`Invalid background task ID: ${key}`);
    return join(root, key);
  };
  const unitOf = (key: string) => `${prefix}${key}.service`;
  const logOf = (key: string) => join(dirOf(key), 'out.log');

  const jobs: BackgroundJobs = {
    async start({ key, command, dir: cwd, serve, until }) {
      const dir = dirOf(key);
      await jobs.stop(key);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const write = (name: string, text: string) => writeFileSync(join(dir, name), text, { mode: 0o600 });
      for (const name of ['result', 'began']) rmSync(join(dir, name), { force: true });
      write('env.sh', script(dir, command));
      write('start.sh', startScript(dir, until));
      write('stop.sh', stopScript(dir));
      const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
      const properties = [
        ...['Type=exec', `RuntimeMaxSec=${seconds}`, 'TimeoutStopSec=5', 'KillMode=control-group'],
        // When memory runs out this is killed first, not the service.
        'OOMScoreAdjust=500',
        ...[`StandardOutput=append:${logOf(key)}`, `StandardError=append:${logOf(key)}`],
        `ExecStopPost=/bin/sh "${join(dir, 'stop.sh')}"`,
        ...(serve ? ['Restart=on-failure', 'RestartSec=1', 'StartLimitBurst=3', 'StartLimitIntervalSec=60'] : []),
      ];
      await sh('systemd-run', [
        ...['--user', '--quiet', `--unit=${unitOf(key)}`, `--working-directory=${cwd}`],
        ...properties.map((p) => `--property=${p}`),
        ...['--', '/bin/sh', join(dir, 'start.sh')],
      ]).catch((e) => {
        // A command that fails at once can be over before systemd, on a busy machine, has noted that it started, and is
        // then reported as failed to start. It did run: look() tells how it ended.
        if (!existsSync(join(dir, 'began'))) throw e;
      });
    },

    async look(key) {
      const active = await systemctl('show', '--property=ActiveState', '--value', unitOf(key));
      if (!['inactive', 'failed'].includes(active)) {
        trimLog(logOf(key));
        return { state: 'running' };
      }
      rmSync(limitDir(unitOf(key)), { recursive: true, force: true });
      // The result is already in a file. A failed unit stays on systemd's list until it is cleared.
      if (active === 'failed') await systemctl('reset-failed', unitOf(key)).catch(() => {});
      return endOf(dirOf(key));
    },

    async limit(key, until) {
      if ((await jobs.look(key)).state !== 'running') throw new Error(tr`It is not running`);
      // The time checked on an automatic restart has to change too.
      writeFileSync(join(dirOf(key), 'start.sh'), startScript(dirOf(key), until), { mode: 0o600 });
      await relimit(unitOf(key), until);
    },

    async stop(key) {
      const unit = unitOf(key);
      rmSync(limitDir(unitOf(key)), { recursive: true, force: true });
      const known = async () => (await systemctl('show', '--property=LoadState', '--value', unit)) !== 'not-found';
      if (!(await known())) return;
      // If it has just ended by itself, systemd says there is no such unit.
      await systemctl('stop', unit).catch(async (e) => {
        if (await known()) throw e;
      });
      // A failed one stays forever and has to be cleared before the name can be used again.
      await systemctl('reset-failed', unit).catch(() => {});
    },

    log(key) {
      const file = logOf(key);
      return { file, tail: logTail(file, TAIL_LINES, TAIL_BYTES) };
    },

    address: (port) => addressOf(port, reach()),

    async tidy(registered) {
      // Tasks are recorded before they start, so one without a record belongs to nobody.
      for (const key of await units(prefix)) if (!registered(key)) await jobs.stop(key);
      for (const key of existsSync(root) ? readdirSync(root) : []) {
        const { mtimeMs } = statSync(join(root, key));
        if (!registered(key) && Date.now() - mtimeMs > KEEP_MS) rmSync(join(root, key), { recursive: true });
      }
    },
  };
  return jobs;
}

/** What this installation has at the moment. */
async function units(prefix: string): Promise<string[]> {
  const out = await systemctl('list-units', '--all', '--plain', '--no-legend', '--no-pager', `${prefix}*`);
  return [...out.matchAll(/^\s*(\S+)\.service\s/gm)].map((m) => (m[1] as string).slice(prefix.length));
}

/** Before removing the service: stops everything of this installation and returns how many there were. */
export async function stopBackground(dataDir: string): Promise<number> {
  if (await backgroundProblem()) return 0;
  const keys = await units(prefixOf(dataDir));
  const jobs = openBackground(dataDir, () => ({ probe: [] }));
  for (const key of keys) await jobs.stop(key);
  return keys.length;
}
