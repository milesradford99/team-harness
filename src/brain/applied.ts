// Whether the service uses the present configuration (D-109): the service records in the database which one it has
// seen, and the web pages compare it with the present one. They are two processes and this record is all they share.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { everyBot, readSettings, type Settings } from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { ISP_KEY } from './line.ts';
import { readPulse } from './pulse.ts';
import type { State } from './state.ts';

/** What the service did with a configuration. */
export interface Outcome {
  /** Why it is not in use; the service still runs with the old one. */
  problem?: string;
  /** What needs a restart to take effect. */
  restart?: string;
  /** Accounts in the replaced configuration that tasks still use. */
  busy: string[];
  /** Which bots are in use; the first one is empty. */
  bots: string[];
}

type InUse = Pick<Outcome, 'busy' | 'bots'>;
export type Applied =
  /** No service is running; it will be used at the next start. */
  | { state: 'off' }
  /** pending: the service is switching to it. */
  | ({ state: 'pending' | 'ok' } & InUse)
  /** failed: it could not be used; restart: it needs a restart. */
  | ({ state: 'failed' | 'restart'; why: string } & InUse);

const create = (db: DatabaseSync) =>
  db.exec(`CREATE TABLE IF NOT EXISTS applied (
    one INTEGER PRIMARY KEY CHECK (one = 1), pid INTEGER NOT NULL, salt TEXT NOT NULL, print TEXT NOT NULL, outcome TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS apply_again (one INTEGER PRIMARY KEY CHECK (one = 1), asked INTEGER NOT NULL)`);

/** The order of keys makes no difference, and undefined is the same as not written. */
export const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );

/** Credentials needed at startup: a change also means switching. Other credentials are read each time they are used. */
export const keysOf = ({ secrets }: State, s: Settings) => ({
  feishu: everyBot(s).map((b) => secrets.get(b.feishuKey)),
  line: s.line && secrets.get(ISP_KEY),
});

/**
 * Wires everything up again although the configuration is the same: the line was confirmed again, or something outside
 * the configuration was fixed.
 */
export function applyAgain(db: DatabaseSync) {
  create(db);
  db.prepare('INSERT OR REPLACE INTO apply_again (one, asked) VALUES (1, ?)').run(Date.now());
}

export const askedAgain = (db: DatabaseSync): number => {
  create(db);
  return Number(db.prepare('SELECT asked FROM apply_again').get()?.asked ?? 0);
};

/**
 * The fingerprint of the present configuration. It covers credentials, so a salt that differs at every start is added
 * before storing. Throws if it cannot be read.
 */
export function fingerprint(state: State, salt: string): string {
  const s = readSettings(state.dataDir);
  const all = canonical([s, s && keysOf(state, s), askedAgain(state.db)]);
  return createHash('sha256').update(salt).update(all).digest('hex');
}

/** The service's side: makes a note for each one it has seen. */
export function appliedLog({ db }: State) {
  const salt = randomUUID();
  return {
    salt,
    write(print: string, outcome: Outcome) {
      create(db);
      db.prepare('INSERT OR REPLACE INTO applied (one, pid, salt, print, outcome) VALUES (1, ?, ?, ?, ?)').run(
        ...[process.pid, salt, print, JSON.stringify(outcome)],
      );
    },
  };
}

export function readApplied(state: State): Applied {
  const { db } = state;
  const pulse = readPulse(db);
  if (!pulse) return { state: 'off' };
  create(db);
  const r = db.prepare('SELECT * FROM applied WHERE pid = ?').get(pulse.pid);
  // Earlier versions only read the configuration at startup.
  if (!r)
    return {
      state: 'restart',
      why: tr`the running version only reads the configuration at startup`,
      busy: [],
      bots: [],
    };
  const { problem, restart, ...used } = JSON.parse(String(r.outcome)) as Outcome;
  let print: string;
  try {
    print = fingerprint(state, String(r.salt));
  } catch (e) {
    return { state: 'failed', why: (e as Error).message, ...used };
  }
  if (print !== r.print) return { state: 'pending', ...used };
  if (problem) return { state: 'failed', why: problem, ...used };
  return restart ? { state: 'restart', why: restart, ...used } : { state: 'ok', ...used };
}

/** Waits at most this long for the service to switch. */
export async function settledApply(state: State, waitMs: number): Promise<Applied> {
  for (const until = Date.now() + waitMs; ; await delay(100)) {
    const now = readApplied(state);
    if (now.state !== 'pending' || Date.now() > until) return now;
  }
}
