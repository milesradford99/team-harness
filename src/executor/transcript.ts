// The agent writes the transcript itself, and on resume it counts as "what was said before" (INV-05). It only grows at
// the end, so at the end of every turn the service notes its length and hash in the session's root directory, out of
// the agent's reach. If that first part ever changes, someone changed the history and it is not continued. What is
// added at the end does not matter: that is a normal turn, or someone's takeover on the machine.
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Agent, Transcripts } from './agent.ts';
import { readRegular } from './safe-fs.ts';
import type { SessionPaths } from './session-dir.ts';

/** The first part that was noted: which file in the transcript directory, how long, and its hash. */
interface Seal {
  sessionId: string;
  file: string;
  size: number;
  sha256: string;
}

const CHUNK = 1024 * 1024;

/** All transcripts in a configuration directory. */
export interface Records extends Transcripts {
  root: string;
}

export const transcriptsIn = (config: string, { transcripts: t }: Agent): Records => ({
  ...t,
  root: join(config, t.dir),
});

/**
 * All transcripts in the transcript directory. The agent names the one level of folders in it after working
 * directories.
 */
export function filesIn({ root, inside }: Records): string[] {
  try {
    if (!lstatSync(root).isDirectory()) return [];
    const dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
    if (inside) return dirs.map((d) => join(d.name, inside)).filter((f) => existsSync(join(root, f)));
    return dirs
      .flatMap((d) => readdirSync(join(root, d.name)).map((f) => join(d.name, f)))
      .filter((f) => f.endsWith('.jsonl'))
      .sort();
  } catch {
    return [];
  }
}

/** Where this session's transcript is in the transcript directory; undefined if there is none. */
export const locate = (t: Records, sessionId: string): string | undefined =>
  filesIn(t).find((f) => t.isFile(f, sessionId));

/**
 * The hash of the first size bytes of the file, or of the whole file without size; undefined if it is not a regular
 * file or not that long.
 */
function digest(path: string, size?: number): { size: number; sha256: string } | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    const end = size ?? st.size;
    if (!st.isFile() || st.size < end) return undefined;
    const hash = createHash('sha256');
    const buf = Buffer.alloc(CHUNK);
    for (let at = 0; at < end; ) {
      const n = readSync(fd, buf, 0, Math.min(CHUNK, end - at), at);
      if (!n) return undefined;
      hash.update(buf.subarray(0, n));
      at += n;
    }
    return { size: end, sha256: hash.digest('hex') };
  } finally {
    closeSync(fd);
  }
}

type SealFile = Pick<SessionPaths, 'transcriptSeal'>;

function lastSeal(p: SealFile): Seal | undefined {
  const text = readRegular(p.transcriptSeal, CHUNK);
  return text === undefined ? undefined : (JSON.parse(text) as Seal);
}

function readSeal(p: SealFile, sessionId: string): Seal | undefined {
  const seal = lastSeal(p);
  return seal?.sessionId === sessionId ? seal : undefined;
}

/** How much of this transcript was there when the last turn ended; 0 if nothing was noted for it. */
export function sealedSize(p: SealFile, sessionId: string, file: string): number {
  const seal = readSeal(p, sessionId);
  return seal?.file === file ? seal.size : 0;
}

/** Which session was noted last. */
export const sealedId = (p: SealFile) => lastSeal(p)?.sessionId;

/**
 * Whether the transcript can still be continued. missing: interrupted before it was written, or the file was cleaned
 * up; changed: earlier content was changed.
 */
export function checkTranscript(t: Records, p: SealFile, sessionId: string): 'ok' | 'missing' | 'changed' {
  const file = locate(t, sessionId);
  if (!file) return 'missing';
  const sealed = readSeal(p, sessionId);
  if (!sealed) return 'ok';
  if (sealed.file !== file) return 'changed';
  return digest(join(t.root, file), sealed.size)?.sha256 === sealed.sha256 ? 'ok' : 'changed';
}

/**
 * A turn has ended and all processes have exited: note the current state. If earlier content was changed during the
 * turn, do not note it, and the next turn will find out.
 */
export function sealTranscript(t: Records, p: SessionPaths, sessionId: string) {
  const file = locate(t, sessionId);
  if (file && checkTranscript(t, p, sessionId) === 'ok') seal(t, p, sessionId, file);
}

/** Notes the current state whatever was noted before. Only use this when the content can be trusted. */
export function seal(t: Records, p: SessionPaths, sessionId: string, file: string) {
  const d = digest(join(t.root, file));
  if (d) writeFileSync(p.transcriptSeal, JSON.stringify({ sessionId, file, ...d } satisfies Seal));
}
