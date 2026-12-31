// The system a thread sees (D-75): the read-only snapshot at the bottom and the thread's own layer on top. The stacked
// system is only for processes in the sandbox. The runner, bubblewrap and others that run outside it always use the
// machine's own programs: a thread can change any program in its own layer, so using those outside the sandbox would
// let the thread run code there.
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { tr } from '../lang/index.ts';
import type { SandboxSpec } from './ipc.ts';
import { NODE, OWN, TOOLS } from './snapshot-scripts.ts';
import { SANDBOX_RUNTIME } from './toolchains.ts';

/** Passed to the runner with init. */
export interface SnapshotView {
  /** Where the stacked system is mounted; only visible in the runner's own mount namespace. */
  root: string;
  /** The environment variables of a login in the snapshot. */
  env: Record<string, string>;
  /** Brought in read-only from the machine: the agent's program and srt's own files. */
  programs: string[];
  /** Commands the platform gives the thread (th-command.ts), at the end of PATH. */
  bin: string;
}

/**
 * System directories the thread can write to. The root itself is read-only, so these cannot be replaced with links to
 * somewhere else.
 */
const WRITABLE = ['/usr', '/etc', '/var', '/opt', '/root', '/srv'];
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function snapshotView(
  session: string,
  dataDir: string,
  env: Record<string, string>,
  argv: string[],
): SnapshotView {
  return { root: join(session, 'root'), env, programs: programFiles(argv, dataDir), bin: join(session, 'bin') };
}

/**
 * Which programs of the machine are still needed in the sandbox: node_modules is brought in as a whole, others with
 * their directory; those in system directories use the snapshot's own.
 */
function programFiles(argv: string[], dataDir: string): string[] {
  const outside = argv.filter(
    (a) => isAbsolute(a) && a !== process.execPath && existsSync(a) && !a.startsWith(dataDir + sep),
  );
  const dirs = outside.flatMap((file) => {
    const at = file.indexOf(`${sep}node_modules${sep}`);
    if (at >= 0) return [file.slice(0, at + `${sep}node_modules`.length)];
    return /^(\/usr)?\/s?bin\//.test(file) ? [] : [dirname(file)];
  });
  return [...new Set([SANDBOX_RUNTIME, ...dirs])];
}

/** Where the stacked system is mounted, and where the thread's own layer is. */
export function overlayDirs(session: string) {
  const [root, upper, work] = ['root', 'sys', 'sys.work'].map((d) => join(session, d)) as [string, string, string];
  for (const d of [root, upper, work]) mkdirSync(d, { recursive: true });
  return { root, upper, work };
}

/**
 * Stacks the system in a mount namespace of its own, drops all privileges, and then starts command (the runner in
 * sandbox mode).
 */
export function overlayLaunch(session: string, snapshot: string, command: string[]): string[] {
  const { root, upper, work } = overlayDirs(session);
  const options = `lowerdir=${snapshot},upperdir=${upper},workdir=${work},userxattr`;
  const enter = `mount -t overlay overlay -o ${q(options)} ${q(root)} && exec setpriv --inh-caps=-all --ambient-caps=-all "$@"`;
  return [
    'unshare',
    '--user',
    '--map-current-user',
    '--keep-caps',
    '--mount',
    '--',
    'sh',
    '-c',
    enter,
    'sh',
    ...command,
  ];
}

/**
 * Takes an empty place in the stacked system, so that bubblewrap can hide or open directories of the machine there. The
 * thread may have changed this system, so go level by level and stop at a link.
 */
function place(root: string, path: string) {
  const parts = path.split(sep).filter(Boolean);
  let at = root;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const there = lstatSync(at, { throwIfNoEntry: false });
    if (there && !there.isSymbolicLink()) continue;
    if (there)
      throw new Error(tr`${path} in the environment of the thread was replaced with a link, so it cannot start.`);
    if (i === parts.length - 1 && !statSync(path).isDirectory()) writeFileSync(at, '', { flag: 'wx' });
    else mkdirSync(at);
  }
}

/**
 * The sandbox's proxy signs HTTPS again with a new temporary CA every turn. Command line tools follow environment
 * variables, but browsers only trust the certificate store in HOME, so put this turn's certificate there; skipped if
 * the environment has no certutil. It runs in the background so that the agent's start is not held up.
 */
const TRUST = `(
  command -v certutil && [ -n "$SSL_CERT_FILE" ] || exit
  db="$HOME/.pki/nssdb"
  mkdir -p "$db"
  [ -f "$db/cert9.db" ] || certutil -d "sql:$db" -N --empty-password
  for _ in 1 2 3; do certutil -d "sql:$db" -D -n team-harness || break; done
  sed '/^-----END CERT/q' "$SSL_CERT_FILE" | certutil -d "sql:$db" -A -a -n team-harness -t C,,
) </dev/null >/dev/null 2>&1 &
exec "$@"`;

/**
 * Replaces the machine's Node in the command with the snapshot's own, and has the browser trust this turn's certificate
 * first. The thread may have changed the sh in PATH, so write the full path.
 */
export const insideArgv = (argv: string[]) => [
  '/bin/sh',
  '-c',
  TRUST,
  'sh',
  ...argv.map((a) => (a === process.execPath ? NODE : a)),
];

const ROOT = ' --ro-bind / / ';

/**
 * The command made by srt mounts the machine's whole system read-only as the root of the sandbox. Replace that with the
 * stacked system; whatever is hidden or opened after it stays the same. srt has no option for this and its version is
 * pinned, so its command is changed directly; if it does not look as expected, do not start.
 */
export function onSnapshot(
  command: string,
  v: SnapshotView,
  { denyRead, allowRead, allowWrite }: SandboxSpec['filesystem'],
  own: Record<string, string | undefined>,
): string {
  const at = command.indexOf(ROOT);
  if (!command.startsWith('bwrap ') || at < 0)
    throw new Error(
      tr`The sandbox command does not have the expected format, so the shared environment cannot be used.`,
    );
  const used = [...denyRead, ...allowRead, ...allowWrite, ...v.programs].filter((p) => existsSync(p));
  for (const p of new Set(used.flatMap((p) => [p, realpathSync(p)]))) place(v.root, p);
  // What the platform sets (placeholder credentials, proxy, git identity) comes first, and the snapshot only adds what
  // is missing; PATH and HOME are the snapshot's.
  const { PATH = '/usr/local/bin:/usr/bin:/bin', ...rest } = v.env;
  const extra = Object.entries(rest).filter(
    ([k]) => !(k in own) && !/^(HOME|USER|PWD|OLDPWD|SHLVL|_)$|proxy$/i.test(k),
  );
  // The platform's commands come first: if the environment also has aliyun, the one that can get the credentials has to
  // be used.
  const env = [...extra, ['PATH', `${TOOLS}:${v.bin}:${PATH}:${OWN}`], ['HOME', '/root']] as [string, string][];
  const mounts = [
    ['--ro-bind', v.root, '/'],
    ...WRITABLE.map((d) => ['--bind', join(v.root, d), d]),
    ['--ro-bind', '/sys', '/sys'],
    ['--tmpfs', '/run'],
    // Snapshots installed earlier have no Node of their own, only an empty file in its place; threads that still use
    // them keep using the machine's.
    ...(statSync(join(v.root, NODE)).size ? [] : [['--ro-bind', process.execPath, NODE]]),
    ...v.programs.map((p) => ['--ro-bind', p, p]),
  ];
  const words = (list: string[]) => list.map(q).join(' ');
  const head = `bwrap ${words(env.flatMap(([k, val]) => ['--setenv', k, val]))}${command.slice('bwrap'.length, at)}`;
  return `${head} ${words(mounts.flat())} ${command.slice(at + ROOT.length)}`;
}

/** Text appended to the system prompt. The same in every turn of a thread, so it does not break the cache. */
export const SNAPSHOT_GUIDE = [
  '# This machine',
  '',
  "This is a copy of the team's shared environment for this thread alone. You can install, change and remove software and settings directly, with sudo where needed. That does not affect other threads and is still there for later messages.",
  'Tools that every thread should have belong in env/setup.sh in the Harness repository, and new threads then have them automatically. The skill team-harness-environment explains how. Keep secrets out of that script.',
].join('\n');
