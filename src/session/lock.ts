// The single-writer lock of a thread (INV-09): only one process may write a thread's transcript at a time; otherwise
// the transcript forks and a turn is silently lost (measured).
//
// A lock file instead of a mark in the database: the lock must lapse by itself when its holder dies, or one crash of
// the service would lock the thread forever.
// The lock file records the holder's pid and start time (so a reused pid is not mistaken for a live holder).
// The start time comes from Linux's /proc; elsewhere it is left empty and only the pid is checked (a reused pid then
// looks alive, which at worst refuses once more and never steals a live lock).
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

interface Owner {
  pid: number;
  start: string;
}

function startTime(pid: number): string | undefined {
  try {
    // Field 22 of /proc/<pid>/stat is the start time. The process name (field 2) may contain spaces, so count from
    // after the last ')'.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}

const me: Owner = { pid: process.pid, start: startTime(process.pid) ?? '' };

function alive(owner: Owner): boolean {
  if (owner.start) return startTime(owner.pid) === owner.start;
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists but belongs to another user.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type LockResult = { ok: true } | { ok: false; holder: number };

export class TopicLocks {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  #path(key: string) {
    return join(this.#dir, `${key}.lock`);
  }

  /** Takes the lock. Returns the pid if another live process holds it; takes it over if the holder is dead. */
  acquire(key: string): LockResult {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.#path(key), 'wx');
        writeSync(fd, JSON.stringify(me));
        closeSync(fd);
        return { ok: true };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const owner = this.#owner(key);
      if (owner && alive(owner)) return { ok: false, holder: owner.pid };
      try {
        unlinkSync(this.#path(key));
      } catch {}
    }
    const owner = this.#owner(key);
    return { ok: false, holder: owner?.pid ?? 0 };
  }

  release(key: string) {
    const owner = this.#owner(key);
    if (owner?.pid === me.pid && owner.start === me.start) {
      try {
        unlinkSync(this.#path(key));
      } catch {}
    }
  }

  #owner(key: string): Owner | undefined {
    try {
      return JSON.parse(readFileSync(this.#path(key), 'utf8')) as Owner;
    } catch {
      return undefined;
    }
  }
}
