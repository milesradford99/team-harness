// Updating the program outside (D-122). It fetches the default branch of the repository recorded when installing; the
// service in the virtual machine can only ask for it. A version is named after its content, so most updates of the
// service, which change nothing here, are over at once.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { tr } from '../lang/index.ts';
import { move, note, ROOT, setNote } from './home.ts';

const run = promisify(execFile);
const FETCH_MS = 120_000;
/** The service waits 5 minutes for the end of an update. */
const DOWNLOAD_MS = 240_000;
/** How many are kept besides the one in use, to go back to when the service does. */
const KEEP = 3;
/** Everything the program needs; it has no packages. */
const PARTS = ['src/host', 'src/lang/index.ts', 'src/lang/text.ts', 'src/lang/zh/host.json'];

const files = (tree: string): string[] =>
  PARTS.flatMap((p) =>
    statSync(join(tree, p)).isDirectory()
      ? readdirSync(join(tree, p), { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile() && !e.name.endsWith('.test.ts'))
          .map((e) => relative(tree, join(e.parentPath, e.name)))
      : [p],
  )
    .map((f) => f.split(sep).join('/'))
    .sort();

/** The protocol of a source tree or an installed version, read without running it. */
export const protocolOf = (tree: string) =>
  Number(/export const PROTOCOL = (\d+);/.exec(readFileSync(join(tree, 'src/host/protocol.ts'), 'utf8'))?.[1]);

/** Installs the program from a source tree and returns its id; nothing is switched. */
export function install(tree: string, root = ROOT): string {
  const hash = createHash('sha256');
  const all = files(tree);
  for (const f of all)
    hash
      .update(`${f}\0`)
      .update(readFileSync(join(tree, f)))
      .update('\0');
  const id = hash.digest('hex').slice(0, 16);
  const to = join(root, 'versions', id);
  if (existsSync(to)) return id;
  mkdirSync(join(root, 'versions'), { recursive: true });
  const staging = mkdtempSync(join(root, 'staging-'));
  for (const f of all) cpSync(join(tree, f), join(staging, f));
  writeFileSync(join(staging, 'package.json'), '{ "type": "module" }\n');
  move(staging, to);
  return id;
}

/** What is installed, the latest first. */
const installed = (root: string) => {
  const at = (v: string) => statSync(join(root, 'versions', v)).ctimeMs;
  return readdirSync(join(root, 'versions')).sort((a, b) => at(b) - at(a));
};

/** The next start uses this version; launch.ts goes back if it does not work. */
export function use(id: string, root = ROOT) {
  const now = note('current', root);
  setNote('failed', undefined, root);
  if (now && now !== id) setNote('previous', now, root);
  setNote('current', id, root);
  const old = installed(root).filter((v) => v !== id && v !== now);
  for (const v of old.slice(KEEP - 1)) rmSync(join(root, 'versions', v), { recursive: true, force: true });
}

/** The latest that is still here and speaks this protocol. */
export const speaking = (protocol: number, root = ROOT): string | undefined =>
  installed(root).find((v) => protocolOf(join(root, 'versions', v)) === protocol);

/**
 * Fetches the latest version and installs it; returns its id. branch: only what a person types on this computer, never
 * what the service says.
 */
export async function fetchLatest(env: NodeJS.ProcessEnv = process.env, branch?: string, root = ROOT): Promise<string> {
  const repo = join(root, 'source.git');
  const web = note('source', root);
  if (!web && !existsSync(repo))
    throw new Error(tr`Where to update from is not recorded on this computer. Install it again.`);
  if (branch && !/^\w[\w./-]*$/.test(branch)) throw new Error(tr`${branch} is not the name of a branch.`);
  const from = branch ? `refs/heads/${branch}` : 'HEAD';
  const options = { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: FETCH_MS, windowsHide: true };
  const git = (...args: string[]) => run('git', ['-C', repo, '-c', 'core.autocrlf=false', ...args], options);
  const tree = mkdtempSync(join(root, 'fetched-'));
  try {
    if (web) {
      // Whoever installed from a package may not have git, and a Mac then offers to install it, whatever is asked of it.
      const url = `${web}/archive/${from}.tar.gz`;
      const curl = ['-fsSL', '--retry', '2', '-o', 'source.tar.gz', url];
      await run('curl', curl, { ...options, cwd: tree, timeout: DOWNLOAD_MS });
      await run('tar', ['-xf', 'source.tar.gz', '--strip-components=1'], { ...options, cwd: tree });
      return install(tree, root);
    }
    await git('fetch', '-q', '--no-tags', '--depth=1', 'origin', `+${from}:refs/heads/latest`);
    const tar = join(tree, 'source.tar');
    await git('archive', '--format=tar', '-o', tar, 'latest', ...PARTS);
    await run('tar', ['-xf', 'source.tar'], { ...options, cwd: tree });
    return install(tree, root);
  } catch (e) {
    const said = (e as { stderr?: string }).stderr?.trim() || (e as Error).message;
    // The address may contain a token.
    throw new Error(tr`Cannot get the new version on this computer: ${said.replace(/(\w+:\/\/)[^/@\s]*@/g, '$1')}`);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}
