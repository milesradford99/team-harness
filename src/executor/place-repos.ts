// Repositories placed in advance (D-05, D-60, D-69): in the first turn of a new thread, the repositories this group can
// read are put into the working directory with git's own shared clones. This is only done while the working directory
// does not exist yet, or if the agent can never change it (sessions with read-only tools). The source is the service's
// own mirror and the agent has not touched the target, so running git outside the sandbox is safe.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { SessionRepo } from '../contracts/index.ts';
import { writeFile } from './safe-fs.ts';

const run = promisify(execFile);
const PARALLEL = 4;
/**
 * Which repositories there are is only in this file, and the system prompt only says where it is: it is read when
 * needed, so any number of repositories takes up no context in every turn.
 */
const INDEX = 'projects/README.md';
const ENV = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: '/nonexistent',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

async function place(ws: string, r: SessionRepo) {
  const dir = join(ws, r.dir);
  // --shared: objects stay in the mirror and are not copied, so even a repository of several hundred MB takes a
  // fraction of a second. origin is changed to the real address, so pull and push go through the gateway as usual.
  const clone = ['-c', 'core.hooksPath=/dev/null', 'clone', '-q', '--shared', r.mirror, dir];
  await run('git', clone, { env: ENV, timeout: 120_000 });
  await run('git', ['-C', dir, 'remote', 'set-url', 'origin', r.url], { env: ENV });
}

/** For a local project, git remote -v shows the address as rewritten this time, so write out the fixed one. */
const lineOf = (r: SessionRepo) =>
  `- ${r.dir}/: ${r.about === undefined ? `${r.ref.name} on ${r.ref.system}` : `local project ${r.url}, ${r.about}`}`;

/**
 * Writes the list, in every turn: the readable repositories change, and threads started earlier do not have the file.
 * The agent can change the working directory, so only write in ways that do not follow links.
 */
export function writeIndex(ws: string, repos: SessionRepo[]) {
  // Even if none can be read any more, what was written before has to change.
  if (!repos.length && !existsSync(join(ws, INDEX))) return;
  writeFile(ws, INDEX, `# Repositories\n\n${repos.map(lineOf).join('\n') || 'None yet'}\n`);
}

/**
 * First turn of a new thread: places all of them. Returns those that could not be placed; the others are not affected.
 */
export async function placeRepos(ws: string, repos: SessionRepo[]): Promise<string[]> {
  const queue = [...repos];
  const failed: string[] = [];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) await place(ws, r).catch(() => failed.push(r?.dir ?? ''));
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return failed;
}

/**
 * For sessions with read-only tools, updates them every turn: whatever differs from last time is cloned again from
 * scratch, and those no longer given are removed. state records what was placed last time, outside the working
 * directory. Returns those that could not be placed.
 */
export async function refreshRepos(ws: string, state: string, repos: SessionRepo[]): Promise<string[]> {
  let before: Record<string, string> = {};
  try {
    before = JSON.parse(readFileSync(state, 'utf8'));
  } catch {}
  const now: Record<string, string> = {};
  for (const r of repos) {
    const head = await run('git', ['-C', r.mirror, 'rev-parse', 'HEAD'], { env: ENV }).catch(() => undefined);
    now[r.dir] = `${r.mirror} ${head?.stdout.trim() ?? ''}`;
  }
  const stale = repos.filter((r) => before[r.dir] !== now[r.dir]);
  const gone = Object.keys(before).filter((dir) => !now[dir]);
  for (const dir of [...gone, ...stale.map((r) => r.dir)]) rmSync(join(ws, dir), { recursive: true, force: true });
  const failed = await placeRepos(ws, stale);
  for (const dir of failed) delete now[dir];
  writeFileSync(state, JSON.stringify(now));
  return failed;
}

/**
 * Text appended to the system prompt; it only says where the list is (D-05). The same in every turn of a thread, so it
 * does not break the cache. fresh: they are updated every turn. base: where the repositories are when not working in
 * the working directory.
 */
export function repoGuide(repos: SessionRepo[], fresh = false, base = ''): string {
  if (!repos.length) return '';
  return [
    '# Repositories in the working directory',
    '',
    `The team's repositories are already here, one directory each, listed in ${base}${INDEX}. For questions about code, find the related repository in the list first, then open it.`,
    fresh
      ? 'They have the code of the default branch and are updated with every message, so files you read earlier may have changed.'
      : 'They were cloned when the thread started. Use them as they are instead of cloning again, and run git pull to get the latest code.',
  ].join('\n');
}
