// Recycles threads that have been quiet for a long time (D-75): the working directory and installed software go, while
// transcript and notes stay, so that someone who comes back can carry on. It takes two steps: first everything is moved
// into <dataDir>/gone/ in an instant, and the thread can start again at any time; then it is deleted slowly, and an
// interrupted deletion continues next time.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sessionPaths } from './session-dir.ts';

const trash = (dataDir: string) => join(dataDir, 'gone');
/**
 * The parts of a session directory that can be prepared again. What stays is the transcript, the notes and a few files
 * the service keeps for itself.
 */
const REMADE = ['ws', 'home', 'tmp', 'run', 'root', 'sys', 'sys.work', 'snapshot', 'team'];

const isDir = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
const changedAt = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/**
 * If this file is in the session directory, the platform furnished the working directory from the start. Earlier
 * threads in direct mode do not have it: users were told they manage those themselves, so they must not be cleaned up
 * for them (D-86).
 */
const OURS = 'ours';
export const markOurs = (sessionRoot: string) => writeFileSync(join(sessionRoot, OURS), '');
export const isOurs = (dataDir: string, sessionKey: string) =>
  existsSync(join(sessionPaths(dataDir, sessionKey).root, OURS));

/**
 * Moves a session's working directory away and returns whether it did. It is left alone if it was used after before: a
 * manual takeover is not a turn, but handing back seals the transcript again. The caller holds the thread's lock.
 */
export function retire(dataDir: string, sessionKey: string, before: Date): boolean {
  const p = sessionPaths(dataDir, sessionKey);
  if (!existsSync(p.ws)) return false;
  if (Math.max(...[p.transcriptSeal, p.runnerState].map(changedAt)) >= before.getTime()) return false;
  const to = join(trash(dataDir), `${sessionKey}-${Date.now().toString(36)}`);
  mkdirSync(to, { recursive: true });
  // ws goes last: the service decides by its existence whether to prepare again, so after an interruption the next time
  // starts from the beginning.
  for (const name of [...REMADE.slice(1), 'ws']) {
    const from = join(p.root, name);
    if (!lstatSync(from, { throwIfNoEntry: false })) continue;
    // Moving to another parent directory needs write access to the directory itself, and the thread may have changed
    // its permissions.
    if (isDir(from)) chmodSync(from, 0o700);
    renameSync(from, join(to, name));
  }
  return true;
}

/** Deletes what has been moved away. */
export async function emptyTrash(dataDir: string): Promise<void> {
  const dir = trash(dataDir);
  for (const name of existsSync(dir) ? readdirSync(dir) : []) await removeTree(join(dir, name));
}

/**
 * Deletes a whole directory. Some, such as Go's module cache, are read-only and cannot be deleted directly, so make
 * them writable first.
 */
export async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch(async () => {
    unlock(path);
    await rm(path, { recursive: true, force: true });
  });
}

/** Only changes directories and does not follow links. */
function unlock(dir: string) {
  chmodSync(dir, 0o700);
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) unlock(join(dir, e.name));
}
