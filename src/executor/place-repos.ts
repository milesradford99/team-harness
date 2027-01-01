// Repositories in the working directory (D-05, D-60, D-69, D-127): a task gets a list and takes out what it needs
// (repo-command.ts). Only sessions with read-only tools, which cannot run commands, have them placed by the service, with
// git's own shared clones. The source is the service's own mirror and the agent can never change the target, so running
// git outside the sandbox is safe.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { SessionRepo } from '../contracts/index.ts';
import { REPO_COMMAND } from './repo-command.ts';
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

/** Written into the mirror by the service (contracts/repos.ts). */
function lastSync(mirror: string): string {
  try {
    const at = new Date(Number(readFileSync(join(mirror, 'last-sync'), 'utf8')) * 1000);
    return `${at.toLocaleString('sv-SE').slice(0, 16)} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  } catch {
    return 'unknown';
  }
}

/** For a local project, git remote -v shows the address as rewritten this time, so write out the fixed one. */
const lineOf = (r: SessionRepo) =>
  `- ${r.dir}/: ${r.about === undefined ? `${r.ref.name} on ${r.ref.system}, last sync ${lastSync(r.mirror)}` : `local project ${r.url}, ${r.about}`}`;

/** How to use them is read with the list, when it is needed, and not in the prompt of every turn. */
const USAGE = `- \`${REPO_COMMAND} open <name>\` puts the latest code of one in the directory shown below, ready to edit, commit and push. It does not change one that is already there: run git pull in it to get the latest code.
- \`${REPO_COMMAND} search <pattern>\` searches the default branch of all of them without taking any out. It takes the options of git grep, such as \`${REPO_COMMAND} search -i 'pay.*timeout' -- '*.ts'\`; \`${REPO_COMMAND} search -l '' -- '*Dockerfile'\` finds files by name.
- \`${REPO_COMMAND} sync [<name>...]\` gets the latest code for searching, of all of them or of those named, and waits until it is there.

Searching sees the code as of the last sync. The list shows when that was at the start of this turn, and each search shows the oldest. After you open or search repositories, those last synced over 5 minutes ago are updated in the background. So run sync only if that is too old for the question, such as when looking for something that was just pushed.

For questions about code, find the related repository here or by searching, then open it and read the files there.`;

/**
 * Writes the list, in every turn: the readable repositories change, and threads started earlier do not have the file.
 * The agent can change the working directory, so only write in ways that do not follow links.
 * commands: it can run commands, so the list also explains how to use the repositories.
 */
export function writeIndex(ws: string, repos: SessionRepo[], commands: boolean) {
  // Even if none can be read any more, what was written before has to change.
  if (!repos.length && !existsSync(join(ws, INDEX))) return;
  const list = repos.map(lineOf).join('\n') || 'None yet';
  writeFile(ws, INDEX, ['# Repositories', ...(commands && repos.length ? [USAGE] : []), `${list}\n`].join('\n\n'));
}

/** Places all of them. Returns those that could not be placed; the others are not affected. */
async function placeRepos(ws: string, repos: SessionRepo[]): Promise<string[]> {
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
  const list = `${base}${INDEX}`;
  if (fresh)
    return [
      '# Repositories in the working directory',
      '',
      `The team's repositories are already here, one directory each, listed in ${list}. For questions about code, find the related repository in the list first, then open it.`,
      'They have the code of the default branch and are updated with every message, so files you read earlier may have changed.',
    ].join('\n');
  return [
    '# Repositories',
    '',
    `The team's repositories are listed in ${list}. None is in the working directory at first: \`${REPO_COMMAND} open <name>\` takes one out, and \`${REPO_COMMAND} search <pattern>\` searches all of them. Use these instead of git clone; the list explains how.`,
  ].join('\n');
}
