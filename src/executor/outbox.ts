// Where files of a thread are kept (D-74). Received files are in in/; whatever the agent puts into out/ is sent, and
// unchanged files are not sent again. The service reads them outside the sandbox while the agent can replace anything
// in there, so it only reads regular files and does not follow links (safe-fs.ts, INV-01).
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { Executor, OutFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { ensureDir, readRegularBytes, writeFile } from './safe-fs.ts';
import type { SessionPaths } from './session-dir.ts';

const MAX_MB = 30;

/**
 * How to describe out/ when working in the session's own directory: the same for every session and without its path, so
 * that the system prompt can share the cache (D-121).
 */
export const OUT_BESIDE = 'the `out` folder next to the working directory (`../out` from there)';

/** Tells the agent how to send files. dir: where to put them. */
export const outboxGuide = (dir: string) =>
  `# Sending files
To send images or files to the people in the thread, put them in ${dir}. They are sent to the thread automatically when the round ends, so there is no need to mention a path in your answer. Only files directly in it are sent, each up to ${MAX_MB} MB; pack folders first.`;

/** Files already handled: name → hash of the content. Kept in the session directory where the agent cannot write. */
function settledIn(p: SessionPaths): Record<string, string> {
  try {
    return JSON.parse(readFileSync(p.sent, 'utf8'));
  } catch {
    return {};
  }
}

const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** A file; if it cannot be sent, why. */
function read(path: string, name: string): OutFile {
  const st = lstatSync(path, { throwIfNoEntry: false });
  const no = (problem: string): OutFile => ({ name, digest: digest(`${problem}${st?.mtimeMs}`), problem });
  if (st?.isDirectory()) return no(tr`a folder has to be packed first`);
  if (st?.isFile() && st.size > MAX_MB * 1024 * 1024) return no(tr`larger than the limit of ${MAX_MB} MB`);
  const data = readRegularBytes(path, MAX_MB * 1024 * 1024);
  if (!data) return no(tr`not a regular file`);
  return data.length ? { name, digest: digest(data), data } : no(tr`the file is empty`);
}

/**
 * Those not handled yet, read one at a time so that several large files are never in memory together. Hidden files do
 * not count.
 */
function* outgoing(p: SessionPaths): Generator<OutFile> {
  if (!lstatSync(p.outbox, { throwIfNoEntry: false })?.isDirectory()) return;
  const settled = settledIn(p);
  for (const name of readdirSync(p.outbox).sort()) {
    if (name.startsWith('.')) continue;
    const file = read(`${p.outbox}/${name}`, name);
    if (settled[name] !== file.digest) yield file;
  }
}

function settle(p: SessionPaths, file: OutFile) {
  writeFile(p.root, 'sent.json', JSON.stringify({ ...settledIn(p), [file.name]: file.digest }));
}

/** The executor's methods for receiving and sending files. */
export function sessionFiles(
  paths: (sessionKey: string) => SessionPaths,
): Pick<Executor, 'inbox' | 'outgoing' | 'settle' | 'clearFiles'> {
  return {
    inbox(sessionKey) {
      const p = paths(sessionKey);
      ensureDir(p.root, p.inbox);
      return p.inbox;
    },
    outgoing: (sessionKey) => outgoing(paths(sessionKey)),
    settle: (sessionKey, file) => settle(paths(sessionKey), file),
    clearFiles(sessionKey) {
      const p = paths(sessionKey);
      const dirs = [p.inbox, p.outbox];
      const had = dirs.some((d) => lstatSync(d, { throwIfNoEntry: false })?.isDirectory() && readdirSync(d).length);
      for (const path of [...dirs, p.sent]) rmSync(path, { recursive: true, force: true });
      return had;
    },
  };
}
