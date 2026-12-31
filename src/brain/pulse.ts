// Whether the brain is alive and Feishu is connected: the brain makes a note in the database every few seconds, and the
// web pages read it.
// Checking the line, preparing the environment and connecting to Feishu at startup can take more than a minute; for
// that time there is a separate "starting" note. Only one brain per data directory may connect to Feishu, which also
// relies on these two notes.
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Versions } from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { SetupError } from './state.ts';

const BEAT_MS = 3000;
/** If there is no new note for this long, the brain counts as not running. */
const DEAD_MS = 4 * BEAT_MS;

export interface Pulse {
  pid: number;
  startedAt: number;
  /** Whether the channel's long-lived connection is up. */
  online: boolean;
  /** The other bots that are not connected, by the number of their Feishu app (D-88). */
  offline: string[];
  /** Which installed version is running; missing if run from source. */
  version?: string;
}

function create(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS pulse (
    one INTEGER PRIMARY KEY CHECK (one = 1), pid INTEGER NOT NULL, started_at INTEGER NOT NULL,
    beat_at INTEGER NOT NULL, online INTEGER NOT NULL, version TEXT
  )`);
  // A separate table instead of a state in pulse: during an update the old version is waiting, and it takes everything
  // in pulse as already started.
  db.exec(`CREATE TABLE IF NOT EXISTS pulse_starting (
    one INTEGER PRIMARY KEY CHECK (one = 1), pid INTEGER NOT NULL, started_at INTEGER NOT NULL, beat_at INTEGER NOT NULL
  )`);
  const columns = db.prepare('PRAGMA table_info(pulse)').all();
  for (const c of ['version', 'offline'].filter((x) => !columns.some(({ name }) => name === x)))
    db.exec(`ALTER TABLE pulse ADD COLUMN ${c} TEXT`);
}

/** Starts taking notes and returns how to stop. Stopping erases them, so the web pages know at once. */
export function startPulse(db: DatabaseSync, online: () => boolean, offline: () => string[] = () => []): () => void {
  create(db);
  const startedAt = Date.now();
  const beat = () =>
    db
      .prepare(
        'INSERT OR REPLACE INTO pulse (one, pid, started_at, beat_at, online, version, offline) VALUES (1, ?, ?, ?, ?, ?, ?)',
      )
      .run(process.pid, startedAt, Date.now(), online() ? 1 : 0, Versions.running ?? null, JSON.stringify(offline()));
  beat();
  clearInterval(starting);
  db.prepare('DELETE FROM pulse_starting WHERE pid = ?').run(process.pid);
  const timer = setInterval(beat, BEAT_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    db.prepare('DELETE FROM pulse WHERE pid = ?').run(process.pid);
  };
}

/** undefined if it is not running. */
export function readPulse(db: DatabaseSync): Pulse | undefined {
  create(db);
  const r = db.prepare('SELECT * FROM pulse WHERE beat_at > ?').get(Date.now() - DEAD_MS);
  if (!r) return undefined;
  const offline = JSON.parse(String(r.offline ?? '[]')) as string[];
  const at = { pid: Number(r.pid), startedAt: Number(r.started_at), online: r.online === 1, offline };
  return r.version ? { ...at, version: String(r.version) } : at;
}

/** The process still exists. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A few steps at startup keep the process busy, so notes come more slowly; if there is no new one for this long it no
 * longer counts as "starting".
 */
const STUCK_MS = 60_000;

/** The brain that is starting and not ready yet; undefined if there is none. */
export function readStarting(db: DatabaseSync): { pid: number; startedAt: number } | undefined {
  create(db);
  const r = db.prepare('SELECT * FROM pulse_starting WHERE beat_at > ?').get(Date.now() - STUCK_MS);
  return r && alive(Number(r.pid)) ? { pid: Number(r.pid), startedAt: Number(r.started_at) } : undefined;
}

/**
 * Waits for the previous one to exit: it may still be finishing when the next one starts.
 */
const LEAVE_MS = 25_000;

/**
 * Claims this data directory before connecting to Feishu, until the process exits. If another brain uses it, waits for
 * that one to exit, and does not start if it stays:
 * with two connected to the same app, Feishu sends each message to one of them at random, and the bot seems to work
 * only now and then.
 */
export async function claimRun(db: DatabaseSync, waitMs = Number(process.env.TH_CLAIM_MS) || LEAVE_MS): Promise<void> {
  create(db);
  for (const until = Date.now() + waitMs; ; await delay(500)) {
    db.exec('BEGIN IMMEDIATE');
    let other: number | undefined;
    try {
      other = [readPulse(db)?.pid, readStarting(db)?.pid].find((p) => p && p !== process.pid && alive(p));
      if (!other) {
        const claim = 'INSERT OR REPLACE INTO pulse_starting (one, pid, started_at, beat_at) VALUES (1, ?, ?, ?)';
        db.prepare(claim).run(process.pid, Date.now(), Date.now());
      }
    } finally {
      db.exec('COMMIT');
    }
    if (!other) break;
    if (Date.now() > until) {
      throw new SetupError(
        tr`A Team Harness process is already running for this data directory (PID ${other}). Stop it first: press Ctrl-C if it runs in a terminal, or use team-harness service remove for the system service.`,
      );
    }
  }
  // It has started; startPulse erases this row.
  const beat = db.prepare('UPDATE pulse_starting SET beat_at = ? WHERE pid = ?');
  starting = setInterval(() => beat.run(Date.now(), process.pid), BEAT_MS);
  starting.unref();
}
let starting: NodeJS.Timeout | undefined;
