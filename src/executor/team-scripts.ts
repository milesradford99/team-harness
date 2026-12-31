// The small scripts that pass over team commands (D-86), one set per thread, written into the session directory by
// team-commands.ts.
import { tr } from '../lang/index.ts';
import { MACHINE, OWN } from './snapshot-scripts.ts';

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/**
 * Directories that belong to the system come from the team's; everything else (home directory, /tmp, data disks) is
 * really the machine's.
 */
export const SYSTEM = [
  'usr',
  'etc',
  'var',
  'opt',
  'root',
  'srv',
  'bin',
  'sbin',
  'lib',
  'lib32',
  'lib64',
  'libx32',
  'boot',
];

export interface TeamView {
  /** The directory of these scripts and stubs. */
  at: string;
  /** Where the stacked system is mounted, and where the thread's own layer is. */
  root: string;
  upper: string;
  /** PATH and the other variables of a login in the team environment. */
  login: string[];
  env: Record<string, string>;
  /** Directories brought in from the machine and writable, and read-only files. */
  binds: string[];
  files: string[];
  /** Commands installed later in the thread need stubs too, except for these names. */
  skip: string[];
  /** The machine's PATH without the stubs: the scripts find their own commands here. */
  machine: string;
  /** The machine's trust bundle. */
  trust?: string | undefined;
}

/**
 * Goes into the stacked system and runs the command of the same name. Afterwards, new commands in the thread's own
 * layer get stubs too.
 */
export const runScript = (v: TeamView) => `#!/bin/sh
# Team Harness: runs the command of the same name from the team's shared environment, in this thread's own copy.
T=${q(v.at)}
case "$0" in "$T"/bin/*) name=\${0##*/} ;; *) name=$0 ;; esac
login=${q(v.login.join(':'))}
path= found=
IFS=:
for d in $PATH; do
  case "$d/" in
    "$T/bin/") path=$path:$T/bin:$login found=1 ;;
    ${SYSTEM.map((d) => `/${d}/*`).join(' | ')}) ;;
    *) path=$path:$d ;;
  esac
done
unset IFS
[ -n "$found" ] || path=$path:$T/bin:$login
export TH_MACHINE_PATH="$PATH"
# Everything below uses the machine's commands: if the thread has bwrap and the like too, the original PATH would lead back to the stubs.
PATH=${q(v.machine)}
${Object.entries(v.env)
  .map(([k, value]) => `[ -n "\${${k}+x}" ] || export ${k}=${q(value)}`)
  .join('\n')}
${v.trust ? `[ -n "$SSL_CERT_FILE" ] || export ${CA_VARS.map((k) => `${k}=${q(v.trust as string)}`).join(' ')}` : ''}
nsenter --user --mount --preserve-credentials --wd="$PWD" -t "$(cat "$T/holder")" -- bwrap --die-with-parent \\
  --bind ${q(v.root)} / --dev-bind /dev /dev --proc /proc --dev-bind /sys /sys --dev-bind / ${MACHINE} \\
  ${v.binds.map((d) => `--bind ${q(d)} ${q(d)}`).join(' ')} ${v.files.map((f) => `--ro-bind ${q(f)} ${q(f)}`).join(' ')} \\
  --ro-bind "$T/in" "$T/bin" --setenv PATH "\${path#:}:${OWN}:$T/back" --chdir "$PWD" -- "$name" "$@"
code=$?
for d in ${v.login.map(q).join(' ')}; do
  for f in ${q(v.upper)}"$d"/*; do
    n=\${f##*/}
    if [ -e "$T/bin/$n" ] || [ ! -f "$f" ] && [ ! -L "$f" ]; then continue; fi
    case ${q(`|${v.skip.join('|')}|`)} in *"|$n|"*) continue ;; esac
    ln -s ../run "$T/bin/$n" 2>/dev/null
  done
done
exit $code
`;

/** Commands installed in /root of the team environment (rustup, pipx and so on) look for their files there. */
export const rootScript = (at: string) => `#!/bin/sh
HOME=/root
. ${q(`${at}/run`)}
`;

/**
 * A team program calls a command only the machine has: pass it back and run it on the machine. The root is changed with
 * pivot_root and not chroot: the kernel does not let processes in a chroot create namespaces, so programs with a
 * sandbox of their own on the machine, such as bwrap and browsers, would not start. Changing the root takes being root
 * for a moment; right after it, switch back to the original user without keeping privileges. A program may clear its
 * environment before starting a child, so without TH_MACHINE_PATH the value written here is used.
 */
export const outScript = (at: string, machine: string, { uid, gid }: { uid: number; gid: number }) => `#!/bin/sh
[ -n "$TH_MACHINE_PATH" ] || TH_MACHINE_PATH=${q(machine)}
path=
IFS=:
for d in $TH_MACHINE_PATH; do [ "$d" = ${q(`${at}/bin`)} ] || path=$path:$d; done
unset IFS
export TH_BACK_PATH="\${path#:}"
PATH=/usr/sbin:/usr/bin:/sbin:/bin exec unshare --user --map-root-user --mount -- sh -c ${q(BACK(uid, gid))} "$PWD" "\${0##*/}" "$@"
`;

const BACK = (
  uid: number,
  gid: number,
) => `mount --rbind ${MACHINE} ${MACHINE} && cd ${MACHINE} && pivot_root . . && umount -l . || exit 126
cd "$0" && PATH=$TH_BACK_PATH && unset TH_BACK_PATH && exec unshare --user --map-user=${uid} --map-group=${gid} -- "$@"`;

/**
 * If the machine's sudo works without a password, it is used as before and installs on the machine. If it needs a
 * password, nobody can type it, so installing system software goes into the thread's own copy, as in the sandbox.
 * Anything else still goes to the machine's sudo, which says why it does not work.
 */
export const sudoScript = (at: string, machine: string | undefined) => `#!/bin/sh
skip=
for a in "$@"; do
  [ -z "$skip" ] || { skip=; continue; }
  case "$a" in -u | -g | -h | -p) skip=1 ;; -* | *=*) ;; *) break ;; esac
done
case "$a" in
  apt | apt-get | dpkg) ${machine ? `${q(machine)} -n true 2>/dev/null || ` : ''}{ . ${q(`${at}/run`)}; exit; } ;;
esac
${machine ? `exec ${q(machine)} "$@"` : `echo ${q(tr`sudo: sudo is not installed on this machine`)} >&2; exit 127`}
`;

/** Environment variables that make command line tools accept the trust bundle, the same as srt sets for the sandbox. */
export const CA_VARS = [
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'PIP_CERT',
  'GIT_SSL_CAINFO',
  'AWS_CA_BUNDLE',
  'CARGO_HTTP_CAINFO',
  'DENO_CERT',
  'CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE',
  'NIX_SSL_CERT_FILE',
];
