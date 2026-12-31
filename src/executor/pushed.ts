// Whether the pull request's current commit was pushed from this session's working directory (D-110). It looks at git's
// own record of pushes, which is only written when a push succeeds, not when someone else's branch is checked out, and
// is the same for every agent. The agent controls the repository, so it is only read as plain files and git is not run
// in it (INV-01). A forged record would only mean following one more pull request it can read anyway.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangeHead } from '../contracts/index.ts';
import { readRegular } from './safe-fs.ts';
import { sessionPaths } from './session-dir.ts';
import { reposIn } from './unsaved.ts';

const MAX = 1024 * 1024;
const BRANCH = /^(?!.*\.\.)[^\0\s\\]+$/;

export function hasPushed(dataDir: string, sessionKey: string, { sha, branch }: ChangeHead): boolean {
  const { ws } = sessionPaths(dataDir, sessionKey);
  if (!sha || !BRANCH.test(branch) || !existsSync(ws)) return false;
  return reposIn(ws).some((repo) => {
    const logs = join(repo, '.git/logs/refs/remotes');
    return remotesIn(logs).some((remote) => {
      // Each line is: old commit, new commit, who, when, a tab, and what was done.
      const lines = readRegular(join(logs, remote, branch), MAX)?.split('\n') ?? [];
      return lines.some((l) => l.split(' ')[1] === sha && l.endsWith('\tupdate by push'));
    });
  });
}

function remotesIn(logs: string): string[] {
  try {
    return readdirSync(logs);
  } catch {
    // Nothing was ever pushed, or .git is the link of a worktree, whose record is in the main directory.
    return [];
  }
}
