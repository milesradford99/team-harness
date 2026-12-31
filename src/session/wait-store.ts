// What a task still waits for or follows after it ends (D-70, D-110): one row each, which survives the task ending and
// the service restarting.
// Who asked for it, which repository to look at, and from when until when are recorded here too.
import type { DatabaseSync } from 'node:sqlite';
import type { ChangeRef } from '../contracts/index.ts';
import { addColumns, atomic } from './schema.ts';
import { like } from './store.ts';
import { AUTOMATIC } from './turn-kinds.ts';
import type { Seen } from './wait-events.ts';

/**
 * checks: the checks have a result; review: a new review; time: a time; follow: waiting for nothing in particular, only
 * following;
 * run: a background command ends; serve: a background service is running and only has a result when it stops (D-102).
 */
export type WaitKind = 'checks' | 'review' | 'time' | 'follow' | 'run' | 'serve';

/** A registered background command or service (D-102). */
export interface Job {
  /** How the executor finds it. */
  key: string;
  /** The name the agent gave it, unique within the thread. */
  name: string;
  command: string;
  dir: string;
  port?: number;
  /** The address found when it was ready; inside: others in the private network can open it too. */
  url?: string;
  inside?: boolean;
}

export interface PendingWait {
  id: number;
  /** The turn that asked for it: the requester, thread and card all come from it. */
  turnId: number;
  threadKey: string;
  kind: WaitKind;
  /** Which pull request to look at; missing if it only waits for a time. */
  change?: ChangeRef;
  /** Which background task; only for run and serve. */
  job?: Job;
  /** Followed until merged or closed: goes on looking after the thing in kind has arrived. */
  follow: boolean;
  /** Already handled and not to be told again; missing if it was never looked at. */
  seen?: Seen | undefined;
  /** The last time something changed, in milliseconds. The longer it is quiet, the less often it is looked at. */
  movedAt: number;
  /** Until when to wait at the latest; follow ignores it. */
  until: number;
  /** What to do afterwards, written by the agent itself. */
  next: string;
}

/**
 * woken: there is a result or time is up; cancelled: someone canceled it; stopped: a finished task was stopped and
 * following ended with it; dropped: it cannot wait any longer, for example because the group cannot read this
 * repository;
 * done: the followed pull request was merged or closed, or the agent already read the background task's result; idle:
 * followed for long without changes.
 */
export type WaitEnd = 'woken' | 'cancelled' | 'stopped' | 'dropped' | 'done' | 'idle';

/**
 * A background task that was registered, including ended ones. said: how it ended, for people to read; not always
 * there.
 */
export interface PastJob extends PendingWait {
  job: Job;
  createdAt: number;
  ended?: { how: WaitEnd; at: number; said: string };
}

/** A pull request's number within the whole service; only one thread can register it at a time (INV-23). */
export const keyOf = ({ ref, number }: ChangeRef): string => `${ref.system}:${ref.name}#${number}`;

type Row = Record<string, string | number | null>;

export class WaitStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    // Only earlier versions use reviews; it stays so that one can go back after an update.
    db.exec(`CREATE TABLE IF NOT EXISTS waits (
      id INTEGER PRIMARY KEY,
      turn_id INTEGER NOT NULL REFERENCES turns(id),
      thread_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      change_json TEXT,
      reviews INTEGER NOT NULL DEFAULT 0,
      until TEXT NOT NULL,
      next TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting',
      result TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      ended_at TEXT
    );
    CREATE INDEX IF NOT EXISTS waits_by_status ON waits (status, thread_key)`);
    addColumns(db, 'waits', {
      change_key: 'TEXT',
      follow: 'INTEGER',
      seen_json: 'TEXT',
      moved_at: 'INTEGER',
      job_json: 'TEXT',
    });
    // Adds the number to older registrations; if two threads wait for the same one, the later one gets no number and
    // waits for its result as before.
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS waits_one_each ON waits (change_key) WHERE status = 'waiting';
      UPDATE OR IGNORE waits SET change_key = json_extract(change_json, '$.ref.system') || ':' ||
        json_extract(change_json, '$.ref.name') || '#' || json_extract(change_json, '$.number')
      WHERE status = 'waiting' AND change_key IS NULL AND change_json IS NOT NULL`);
  }

  atomic = <T>(work: () => T): T => atomic(this.#db, work);

  /** If this pull request is already registered, the database refuses. */
  add(w: Omit<PendingWait, 'id'>): PendingWait {
    const r = this.#db
      .prepare(
        `INSERT INTO waits (turn_id, thread_key, kind, change_json, change_key, reviews, follow, seen_json, moved_at, until, next, job_json)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ...[w.turnId, w.threadKey, w.kind, w.change ? JSON.stringify(w.change) : null],
        ...[w.change ? keyOf(w.change) : null, Number(w.follow), w.seen ? JSON.stringify(w.seen) : null],
        ...[w.movedAt, new Date(w.until).toISOString(), w.next, w.job ? JSON.stringify(w.job) : null],
      );
    return { ...w, id: Number(r.lastInsertRowid) };
  }

  /** Changes one that is still waiting. */
  save({ id, turnId, kind, follow, seen, movedAt, until, next, job }: PendingWait) {
    this.#db
      .prepare(
        `UPDATE waits SET turn_id = ?, kind = ?, follow = ?, seen_json = ?, moved_at = ?, until = ?, next = ?, job_json = ?
         WHERE id = ? AND status = 'waiting'`,
      )
      .run(
        ...[turnId, kind, Number(follow), seen ? JSON.stringify(seen) : null, movedAt],
        ...[new Date(until).toISOString(), next, job ? JSON.stringify(job) : null, id],
      );
  }

  /**
   * Only changes the latest time: the admin console is another process, and the service may be changing the rest.
   * Returns false if it has already ended.
   */
  limit(id: number, until: number): boolean {
    const sql = `UPDATE waits SET until = ? WHERE id = ? AND status = 'waiting'`;
    return this.#db.prepare(sql).run(new Date(until).toISOString(), id).changes > 0;
  }

  /** Those still waiting; with a thread, only that thread's. */
  waiting(threadKey?: string): PendingWait[] {
    const rows = this.#db
      .prepare(`SELECT * FROM waits WHERE status = 'waiting' AND (?1 IS NULL OR thread_key = ?1) ORDER BY id`)
      .all(threadKey ?? null) as Row[];
    return rows.map(waitOf);
  }

  /** If this one is still waiting, how it is now. */
  live(id: number): PendingWait | undefined {
    const r = this.#db.prepare(`SELECT * FROM waits WHERE id = ? AND status = 'waiting'`).get(id) as Row | undefined;
    return r && waitOf(r);
  }

  /** The one that has this pull request registered. */
  holding(change: ChangeRef): PendingWait | undefined {
    const sql = `SELECT * FROM waits WHERE status = 'waiting' AND change_key = ?`;
    const r = this.#db.prepare(sql).get(keyOf(change)) as Row | undefined;
    return r && waitOf(r);
  }

  /** Background tasks: all registered now, and those that ended after since (milliseconds), newest first. */
  jobs(since: number): PastJob[] {
    const sql = `SELECT * FROM waits WHERE job_json IS NOT NULL AND (status = 'waiting' OR ended_at >= ?) ORDER BY id DESC`;
    const rows = this.#db.prepare(sql).all(new Date(since).toISOString()) as Row[];
    return rows.map((r) => ({
      ...(waitOf(r) as PendingWait & { job: Job }),
      createdAt: Date.parse(String(r.created_at)),
      ...(r.status === 'waiting'
        ? {}
        : { ended: { how: r.status as WaitEnd, at: Date.parse(String(r.ended_at)), said: String(r.result ?? '') } }),
    }));
  }

  /** One that has ended, and how. */
  ended(id: number): { wait: PendingWait; how: WaitEnd } | undefined {
    const r = this.#db.prepare(`SELECT * FROM waits WHERE id = ? AND status != 'waiting'`).get(id) as Row | undefined;
    return r && { wait: waitOf(r), how: r.status as WaitEnd };
  }

  /** The last time this thread followed it, someone canceled that. */
  declined(threadKey: string, change: ChangeRef): boolean {
    const sql =
      'SELECT status FROM waits WHERE thread_key = ? AND change_key = ? AND follow = 1 ORDER BY id DESC LIMIT 1';
    return this.#db.prepare(sql).get(threadKey, keyOf(change))?.status === 'cancelled';
  }

  /**
   * Whether this thread was running at this moment. The platform's times are only to the second, so a little is allowed
   * on both sides; for one interrupted by a restart nobody knows when it stopped, so it does not count.
   */
  ranAt(threadKey: string, at: number): boolean {
    const [start, end] = [at + 2000, at - 5000].map((t) => new Date(t).toISOString()) as [string, string];
    const sql = `SELECT 1 FROM turns WHERE thread_key = ? AND status != 'interrupted' AND started_at <= ?
                 AND (ended_at IS NULL OR ended_at >= ?)`;
    return !!this.#db.prepare(sql).get(threadKey, start, end);
  }

  /** After this request someone spoke in the thread again, and that is done. */
  spokenSince(threadKey: string, replyId: number): boolean {
    const sql = `SELECT 1 FROM turns WHERE thread_key = ? AND COALESCE(reply_id, id) > ? AND ended_at IS NOT NULL
                 AND NOT (${like(AUTOMATIC)})`;
    return !!this.#db.prepare(sql).get(threadKey, replyId);
  }

  /** The last turn that ran in the thread was stopped by someone. One canceled before it ran does not count. */
  halted(threadKey: string): boolean {
    const sql = `SELECT status FROM turns WHERE thread_key = ? AND started_at IS NOT NULL AND status != 'joined'
                 ORDER BY started_at DESC, id DESC LIMIT 1`;
    return this.#db.prepare(sql).get(threadKey)?.status === 'stopped';
  }

  /** No longer waiting. Returns false if it had already ended. */
  end(id: number, status: WaitEnd, result: string): boolean {
    const r = this.#db
      .prepare(
        `UPDATE waits SET status = ?, result = ?, ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND status = 'waiting'`,
      )
      .run(status, result, id);
    return r.changes > 0;
  }
}

const waitOf = (r: Row): PendingWait => ({
  id: Number(r.id),
  turnId: Number(r.turn_id),
  threadKey: String(r.thread_key),
  kind: r.kind as WaitKind,
  ...(r.change_json ? { change: JSON.parse(String(r.change_json)) as ChangeRef } : {}),
  ...(r.job_json ? { job: JSON.parse(String(r.job_json)) as Job } : {}),
  follow: !!r.follow,
  seen: r.seen_json ? (JSON.parse(String(r.seen_json)) as Seen) : undefined,
  movedAt: Number(r.moved_at ?? Date.parse(String(r.created_at))),
  until: Date.parse(String(r.until)),
  next: String(r.next),
});
