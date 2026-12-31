// Development tools on this machine: where they are installed, what PATH is in the sandbox, and which parts of the home
// directory to open read-only (INV-01, D-68). Which tools the sandbox can use is decided only here. It does not guess
// from directory names: a tool installed in the home directory is run once and says itself where it is installed.
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tr } from '../lang/index.ts';

export interface Kind {
  name: string;
  program: string;
  /** Run with these arguments, it prints the installation directory. */
  where: string[];
  /**
   * What belongs to it in the installation directory. Only these are opened: the directory may be ~/.local itself,
   * which also contains logins.
   */
  parts: string[];
  /**
   * Run once in the sandbox; success means it works. It has to use files in the installation directory, since asking
   * for the version would not show a problem.
   */
  probe: string;
}

/** To support another toolchain, add a line here. */
export const KINDS: Kind[] = [
  {
    name: 'npm',
    program: 'npm',
    where: ['prefix', '-g'],
    parts: ['bin', 'lib'],
    probe: 'npm exec --no-update-notifier --offline -c "node --version"',
  },
  {
    name: 'Go',
    program: 'go',
    where: ['env', 'GOROOT'],
    parts: ['bin', 'lib', 'pkg', 'src', 'VERSION', 'go.env'],
    probe: 'go list -deps fmt',
  },
  {
    name: 'Python',
    program: 'python3',
    where: ['-c', 'import sys; print(sys.base_prefix)'],
    parts: ['bin', 'lib', 'include'],
    probe: 'python3 -c "import json, ssl"',
  },
  {
    name: 'Rust',
    program: 'rustc',
    where: ['--print', 'sysroot'],
    parts: ['bin', 'lib', 'libexec'],
    probe: 'rustc --version && cargo --version',
  },
];

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * srt first runs a small program of its own in the sandbox (seccomp on Linux), so if team-harness is installed in the
 * home directory, that has to be readable too.
 */
export const SANDBOX_RUNTIME = dirname(dirname(fileURLToPath(import.meta.resolve('@anthropic-ai/sandbox-runtime'))));

const inside = (dir: string, path: string) => path.startsWith(`${dir}${sep}`);
export const inHome = (path: string) => [homedir(), real(homedir())].some((h) => inside(h, path));

/**
 * What a sandbox on the machine's own system sees of its root directory: what programs need to run.
 * Everything else is hidden without having to be known, such as /run with sign-ins of other programs, or a /data
 * somebody added. bin and lib are directories of their own on some systems; /nix is where NixOS keeps its programs.
 */
const SYSTEM = new Set(['usr', 'bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32', 'etc', 'dev', 'proc', 'sys', 'nix']);

/** A link at the top needs no hiding: what it leads to is either hidden or part of the system. */
const hiddenDirs = () =>
  readdirSync('/', { withFileTypes: true })
    .filter((e) => !SYSTEM.has(e.name) && !e.isSymbolicLink())
    .map((e) => join('/', e.name));

/** The root itself does not count: opening it for a program there would open everything. */
export const hidden = (path: string) => inHome(path) || (path !== sep && !SYSTEM.has(path.split(sep)[1] ?? ''));

const pathDirs = () =>
  (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).filter((d) => isAbsolute(d) && existsSync(d));

/** This program in PATH, without resolving links; undefined if there is none. */
export function onPath(program: string): string | undefined {
  return pathDirs()
    .map((d) => join(d, program))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

const asked = new Map<string, string | undefined>();

/**
 * Asked once and remembered; asked again if the program moves (upgrade, version switch). Shims (asdf, rustup) also
 * answer with the real installation directory.
 */
function installDir({ program, where }: Kind, file: string): string | undefined {
  const key = `${file} ${real(file)}`;
  if (!asked.has(key)) {
    let dir: string | undefined;
    try {
      const said = execFileSync(file, where, {
        cwd: homedir(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 10_000,
      }).trim();
      if (isAbsolute(said) && existsSync(said)) dir = real(said);
    } catch {}
    if (!dir)
      console.error(tr`Cannot determine where ${program} is installed; it may not work in the sandbox: ${file}`);
    asked.set(key, dir);
  }
  return asked.get(key);
}

/**
 * Tools installed where the sandbox cannot look, such as the home directory or /opt: at which entry of PATH they were
 * found and where they are installed. Those of the system are readable anyway.
 */
function hiddenTools(): { foundIn: string; root: string; parts: string[] }[] {
  return KINDS.flatMap((kind) => {
    const file = onPath(kind.program);
    if (!file || !(hidden(file) || hidden(real(file)))) return [];
    const root = installDir(kind, file);
    return root ? [{ foundIn: dirname(file), root, parts: kind.parts }] : [];
  });
}

/**
 * PATH in the sandbox, in the same order as before but with real directories only: shims are replaced with the real
 * programs, symbolic links are resolved, and missing ones are dropped. The sandbox
 * only shows the real directories, not the links in the home directory that lead to them.
 */
export function toolPath(): string[] {
  const tools = hiddenTools();
  const dirs = pathDirs().flatMap((d) => [
    ...tools.filter((t) => t.foundIn === d).map((t) => join(t.root, 'bin')),
    real(d),
  ]);
  // The current Node is always in the sandbox: #!/usr/bin/env node has to find it.
  const node = dirname(process.execPath);
  return [...new Set(dirs.includes(node) ? dirs : [node, ...dirs])].filter((d) => existsSync(d));
}

/**
 * The home directory of the service's account is hidden entirely: it contains the account's git login, ssh keys and its
 * own agent settings (INV-01). Opened read-only: the sandbox's own launcher, the part that contains the program to
 * start, the directories in PATH, and the installed files of each tool.
 */
export function homeRules(argv: string[]): { denyRead: string[]; allowRead: string[] } {
  const home = homedir();
  if (dirname(home) === home) return { denyRead: [], allowRead: [] };
  return { denyRead: [home], allowRead: programFiles(argv).filter(inHome) };
}

/**
 * For what uses the machine's own system, which is tool processes and, without the shared environment, threads: besides
 * the home directory, everything at the top that is not part of the system is hidden too. The same programs are opened
 * again, and the certificate of a private CA.
 */
export function machineRules(argv: string[]): { denyRead: string[]; allowRead: string[] } {
  const ca = process.env.NODE_EXTRA_CA_CERTS;
  const files = [...programFiles(argv), ...(ca && existsSync(ca) ? [ca, real(ca)] : [])];
  return { denyRead: [...hiddenDirs(), ...homeRules(argv).denyRead], allowRead: files.filter(hidden) };
}

/** The files of the programs a sandbox needs, wherever they are. */
function programFiles(argv: string[]): string[] {
  const block = (file: string) => {
    const at = file.indexOf(`${sep}node_modules${sep}`);
    return at < 0 ? dirname(file) : file.slice(0, at + `${sep}node_modules`.length);
  };
  const programs = [
    SANDBOX_RUNTIME,
    ...argv.filter((a) => isAbsolute(a) && existsSync(a)).map(block),
    ...toolPath(),
    ...hiddenTools().flatMap((t) => t.parts.map((part) => join(t.root, part)).filter((d) => existsSync(d))),
  ];
  return [...new Set(programs)];
}
