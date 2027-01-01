// Reads and writes the session directory from outside the sandbox. The agent can change files there and replace any of
// them with a link to the service's data files. If the service followed it when writing, it would overwrite its own
// data; when reading, it would collect secrets as if they were notes (INV-01). So the service only touches session
// directories through the functions here: they do not follow links, and they write by creating a temporary file and
// renaming it, which only replaces the link itself.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import type { TextFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/**
 * Makes sure that dir under base is a real directory, checking every level on the way; links and files are deleted and
 * created again. base itself is controlled by the service.
 */
export function ensureDir(base: string, dir: string) {
  const rel = relative(base, dir);
  if (rel.startsWith('..')) throw new Error(tr`Path out of bounds: ${dir}`);
  mkdirSync(base, { recursive: true });
  let at = base;
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (st?.isDirectory()) continue;
    if (st) rmSync(at, { force: true });
    mkdirSync(at);
  }
}

/** Writes a file under base; left alone if the content is the same. */
export function writeFile(base: string, path: string, content: string | Buffer, executable = false) {
  const target = join(base, path);
  if (relative(base, target).startsWith('..')) throw new Error(tr`Path out of bounds: ${path}`);
  ensureDir(base, dirname(target));
  if (readRegularBytes(target, Number.POSITIVE_INFINITY)?.equals(Buffer.from(content))) return;
  if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) rmSync(target, { recursive: true, force: true });
  const tmp = `${target}.th-${process.pid}`;
  rmSync(tmp, { force: true });
  // wx: fails if the file exists, even as a link.
  writeFileSync(tmp, content, { flag: 'wx', mode: executable ? 0o755 : 0o644 });
  renameSync(tmp, target);
}

/**
 * Reads a regular file; returns undefined for links, directories, pipes, files with other hard links, and files over
 * max bytes. from: leaves out what is before this byte, which then does not count towards max.
 */
export const readRegular = (path: string, max: number, from = 0) => readRegularBytes(path, max, from)?.toString('utf8');

export function readRegularBytes(path: string, max: number, from = 0): Buffer | undefined {
  let fd: number;
  try {
    // O_NONBLOCK: should it be a pipe, opening it does not hang.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size - from > max) return undefined;
    if (!from) return readFileSync(fd);
    const rest = Buffer.alloc(Math.max(0, st.size - from));
    return rest.subarray(0, readSync(fd, rest, 0, rest.length, from));
  } finally {
    closeSync(fd);
  }
}

/**
 * The largest size of a note: it is read into memory and stored in the database as a whole, so agents cannot write as
 * much as they like. 16 KB is about 5,000 Chinese characters, as the instructions for the agent say (memory/guide.ts).
 * The limit on the number only guards against tens of thousands of files at once; the earlier limit of 300 kept teams
 * with many notes from adding new ones. The memory module says which were not accepted.
 */
const MAX_NOTE_BYTES = 16 * 1024;
const MAX_NOTES = 5000;

/** The three layers in the notes directory (D-59). */
export const NOTE_FOLDERS = ['personal', 'group', 'global'];

/**
 * The .md files in the top level of the notes directory and in its three folders, and all names (folders end with /).
 * Returns undefined if the directory itself was replaced.
 */
export function readNotes(dir: string): { files: TextFile[]; names: string[] } | undefined {
  const isDir = (d: string) => !!lstatSync(d, { throwIfNoEntry: false })?.isDirectory();
  if (!isDir(dir)) return undefined;
  const names: string[] = [];
  const files: TextFile[] = [];
  const folders = NOTE_FOLDERS.filter((f) => isDir(join(dir, f))).map((f) => `${f}/`);
  for (const folder of ['', ...folders]) {
    if (folder) names.push(folder);
    for (const name of readdirSync(join(dir, folder)).sort()) {
      names.push(folder + name);
      if (!/^[\w][\w.-]{0,100}\.md$/.test(name) || files.length >= MAX_NOTES) continue;
      const content = readRegular(join(dir, folder, name), MAX_NOTE_BYTES);
      if (content !== undefined) files.push({ path: folder + name, content });
    }
  }
  return { files, names };
}
