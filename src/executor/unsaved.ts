// Before recycling a working directory, looks for code in it that has not been pushed (D-75). The agent controls the
// repositories: running git in one would run commands it wrote into .git/config, and this is outside the sandbox
// (INV-01). So create an empty git directory with a configuration of our own, and only point it at the repository's
// commits, branches and index.
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readRegular } from './safe-fs.ts';
import { sessionPaths } from './session-dir.ts';

const run = promisify(execFile);
/** Repositories are under projects/, local projects one level deeper; anything below that belongs to dependencies. */
const DEPTH = 3;
const SEEN = ['objects', 'refs', 'packed-refs', 'index'];

export function reposIn(dir: string, depth = DEPTH): string[] {
  const inside = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
  if (inside.some((d) => d.name === '.git')) return [dir];
  return depth ? inside.flatMap((d) => (d.name === 'node_modules' ? [] : reposIn(join(dir, d.name), depth - 1))) : [];
}

async function unsavedIn(repo: string): Promise<boolean> {
  const own = mkdtempSync(join(tmpdir(), 'th-look-'));
  try {
    for (const name of SEEN) symlinkSync(join(repo, '.git', name), join(own, name));
    writeFileSync(join(own, 'HEAD'), readRegular(join(repo, '.git/HEAD'), 4096) ?? '');
    writeFileSync(join(own, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
    const git = async (...args: string[]) => {
      const env = {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        ...{ HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
      };
      const all = [`--git-dir=${own}`, `--work-tree=${repo}`, ...args];
      return (await run('git', all, { cwd: repo, env, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })).stdout;
    };
    // A submodule has a .git/config of its own, so do not look inside.
    if (await git('status', '--porcelain', '--ignore-submodules=all')) return true;
    return !!(await git('rev-list', '-n1', 'HEAD', '--branches', '--glob=refs/stash', '--not', '--remotes'));
  } catch {
    // When it is impossible to tell, assume there is some.
    return true;
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
}

/** Whether any repository in this session's working directory has changes that were not committed or not pushed. */
export async function hasUnsaved(dataDir: string, sessionKey: string): Promise<boolean> {
  const { ws } = sessionPaths(dataDir, sessionKey);
  if (!existsSync(ws)) return false;
  for (const repo of reposIn(ws)) if (await unsavedIn(repo)) return true;
  return false;
}
