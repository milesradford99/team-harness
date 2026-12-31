// The session of the main chat is replaced every day (D-69) and its directory is deleted. Before that, the transcript
// is moved to <dataDir>/past/ and kept for a while for the admin console. It is outside the session directory: the
// sandbox cannot read the data directory, so when the readable repositories change, a new session cannot see what was
// read before.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Agent } from './agent.ts';
import { AGENTS } from './executor.ts';
import type { RecordOptions } from './record.ts';
import { removeTree } from './recycle.ts';
import { sessionPaths } from './session-dir.ts';
import { filesIn, locate, transcriptsIn } from './transcript.ts';

/** Which session of which chat. */
export interface EndedSession {
  threadKey: string;
  sessionKey: string;
  sessionId: string | undefined;
}

/** A copy that was kept, laid out like a session directory. */
export interface Kept {
  config: string;
  transcriptSeal: string;
}

const root = (dataDir: string) => join(dataDir, 'past');
const folder = (dataDir: string, threadKey: string) =>
  join(root(dataDir), createHash('sha256').update(threadKey).digest('hex').slice(0, 16));
const inside = (dir: string): Kept => ({ config: join(dir, 'cfg'), transcriptSeal: join(dir, 'transcript.json') });
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
const isDir = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();

/**
 * Moves the whole folder. The agent may have changed its permissions, and moving it to another parent needs write
 * access to the folder itself.
 */
function moveAll(agent: Agent, from: string, to: string): boolean {
  const records = transcriptsIn(from, agent);
  if (!filesIn(records).length) return false;
  chmodSync(records.root, 0o700);
  mkdirSync(to, { recursive: true });
  renameSync(records.root, transcriptsIn(to, agent).root);
  return true;
}

/**
 * Transcripts of direct mode are in the machine owner's own directory; those stay there, and only this session's is
 * copied.
 */
function copyOne(agent: Agent, own: string, sessionId: string | undefined, to: string): boolean {
  const from = transcriptsIn(own, agent);
  const file = sessionId && locate(from, sessionId);
  if (!file) return false;
  const target = transcriptsIn(to, agent).root;
  mkdirSync(dirname(join(target, file)), { recursive: true });
  copyFileSync(join(from.root, file), join(target, file));
  const children = agent.transcripts.child && dirname(agent.transcripts.child(file, 'x'));
  if (children && isDir(join(from.root, children)))
    cpSync(join(from.root, children), join(target, children), { recursive: true });
  return true;
}

/**
 * The session is no longer used: keep its transcript. The caller holds the session's lock and deletes the session
 * directory afterwards.
 */
export function keepRecord({ dataDir, agent, direct }: RecordOptions, old: EndedSession) {
  const from = sessionPaths(dataDir, old.sessionKey);
  const dir = join(folder(dataDir, old.threadKey), String(Date.now()));
  const to = inside(dir);
  const kept = direct
    ? copyOne(AGENTS[agent], direct.home ?? AGENTS[agent].ownConfig(), old.sessionId, to.config)
    : Object.values(AGENTS).filter((a) => moveAll(a, from.config, to.config)).length > 0;
  if (kept && existsSync(from.transcriptSeal)) copyFileSync(from.transcriptSeal, to.transcriptSeal);
}

/** Transcripts left by earlier sessions of a chat, newest first. */
export const keptRecords = (dataDir: string, threadKey: string): Kept[] => {
  const dir = folder(dataDir, threadKey);
  return names(dir)
    .sort((a, b) => Number(b) - Number(a))
    .map((name) => inside(join(dir, name)));
};

/** Deletes those replaced earlier than before. The folder name is the time of replacement. */
export async function dropKept(dataDir: string, before: Date): Promise<void> {
  for (const chat of names(root(dataDir)))
    for (const name of names(join(root(dataDir), chat)))
      if (Number(name) < before.getTime()) await removeTree(join(root(dataDir), chat, name));
}
