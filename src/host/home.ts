// The directory of the program outside on the computer:
//   launch.ts      starts the version in use; stays the same when versions change
//   versions/<id>/ one directory per version; `current` has the id of the one in use
//   source.git     where updates come from, recorded when installing; the file `source` instead if from a package
//   package/       what a package has brought, until everything is installed
//   lima/, vm/     Lima and the virtual machine
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ROOT = process.env.TH_HOST_ROOT ?? join(homedir(), '.team-harness-vm');

/**
 * The small files next to it. `current`: Windows needs special rights for links, so it is a file too. `previous`: goes
 * back to this one unless the current one works. `failed`: did not work. `answer`: the end of the last update the
 * service asked for. `met`: the version that has spoken to a service with the same protocol. `command`: where the team-harness
 * command was put. `creating`: the virtual machine is being created, so there is nothing in it yet. `source`: the address
 * of the repository on GitHub, if installed from a package.
 */
export type Note = 'current' | 'previous' | 'failed' | 'answer' | 'met' | 'command' | 'creating' | 'source';

export function note(name: Note, root = ROOT): string | undefined {
  try {
    return readFileSync(join(root, name), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Renames. On Windows, a virus scanner may hold on to new files for a moment. */
export function move(from: string, to: string) {
  for (let n = 1; ; n++)
    try {
      return renameSync(from, to);
    } catch (e) {
      if (process.platform !== 'win32' || n === 20) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
}

/** Renaming is atomic, so a crash leaves the old or the new content, never half of it. */
export function setNote(name: Note, text: string | undefined, root = ROOT) {
  const file = join(root, name);
  if (text === undefined) return rmSync(file, { force: true });
  writeFileSync(`${file}.next`, text);
  move(`${file}.next`, file);
}
