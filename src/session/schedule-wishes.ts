// What admins click in the admin console (D-101, D-107): the console only records a request and the service
// carries it out. Pending, waiting, failed and withdrawn are recorded explicitly.
import type { DatabaseSync } from 'node:sqlite';
import type { TurnModel } from '../contracts/index.ts';
import { addColumns } from './schema.ts';

/**
 * Pause, delete, move to the team group, move back to the original chat, run once now, change the bot, change the
 * model.
 */
export type WishKind = 'pause' | 'delete' | 'move' | 'back' | 'run' | 'bot' | 'model';
/**
 * pending: for the service to carry out; waiting: for the person to agree or send a message; failed: can be retried;
 * cancelling: the service has to withdraw it and wrap up the card.
 */
export type WishState = 'pending' | 'waiting' | 'failed' | 'cancelling';

/** What to change to; if missing, the first bot when changing the bot, or the bot's own when changing the model. */
export interface WishFor {
  bot?: string | undefined;
  model?: TurnModel | undefined;
  /** The group to move to; if missing, the current team group. */
  target?: string | undefined;
  /** The admin confirmed enabling this bot in that group (D-88). */
  allowEnable?: boolean | undefined;
}
export interface Wish extends WishFor {
  scheduleId: number;
  what: WishKind;
  state: WishState;
  /** Who clicked, for people to read. */
  by: string;
  at: number;
  /** Why it failed; while waiting for the person, who has to do what. */
  trouble: string | undefined;
  /** A card was sent to the person; waiting for them to agree or send a message. */
  asked: boolean;
}

/**
 * Which pending kinds are dropped when this one is clicked. The others are independent: running once now must not wipe
 * a move that is waiting for consent.
 */
const REPLACES: Partial<Record<WishKind, WishKind[]>> = {
  move: ['back'],
  back: ['move'],
  delete: ['pause', 'move', 'back', 'run', 'bot', 'model'],
};

const TABLE = `CREATE TABLE IF NOT EXISTS schedule_wishes (
  schedule_id INTEGER NOT NULL, what TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL,
  trouble TEXT, asked INTEGER NOT NULL DEFAULT 0, for_json TEXT, state TEXT NOT NULL DEFAULT 'pending',
  PRIMARY KEY (schedule_id, what)
)`;

/**
 * A task used to have only one request, and the primary key cannot be changed, so a new table takes over what is
 * pending. The console and the service may open it at the same time, so it is checked again inside the transaction.
 */
function open(db: DatabaseSync) {
  db.exec(TABLE);
  const old = () => !db.prepare(`SELECT 1 FROM pragma_table_info('schedule_wishes') WHERE name = 'for_json'`).get();
  if (old()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (old())
        db.exec(`ALTER TABLE schedule_wishes RENAME TO old_schedule_wishes; ${TABLE};
          INSERT INTO schedule_wishes (schedule_id, what, by, at, trouble, asked, state)
            SELECT schedule_id, what, by, at, trouble, asked,
              CASE WHEN trouble IS NULL THEN 'pending' WHEN asked != 0 THEN 'waiting' ELSE 'failed' END
            FROM old_schedule_wishes;
          DROP TABLE old_schedule_wishes`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  addColumns(db, 'schedule_wishes', { state: `TEXT NOT NULL DEFAULT 'pending'` });
  db.exec(`UPDATE schedule_wishes SET state = CASE WHEN asked != 0 THEN 'waiting' ELSE 'failed' END
    WHERE state = 'pending' AND trouble IS NOT NULL`);
}

export class ScheduleWishes {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    open(db);
  }

  /** Someone clicked in the console; one of the same kind that is still pending is replaced. */
  wish(scheduleId: number, what: WishKind, by: string, change: WishFor = {}) {
    for (const old of REPLACES[what] ?? []) this.granted(scheduleId, old);
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO schedule_wishes (schedule_id, what, by, at, trouble, asked, for_json, state)
         VALUES (?, ?, ?, ?, NULL, 0, ?, 'pending')`,
      )
      .run(scheduleId, what, by, Date.now(), JSON.stringify(change));
  }

  /** In the order they were clicked. */
  wishes(): Wish[] {
    const rows = this.#db.prepare('SELECT * FROM schedule_wishes ORDER BY at, rowid').all();
    return rows.map((r) => ({
      ...(JSON.parse(String(r.for_json ?? '{}')) as WishFor),
      ...{ scheduleId: Number(r.schedule_id), what: r.what as WishKind, state: (r.state || 'pending') as WishState },
      ...{ by: String(r.by), at: Number(r.at) },
      ...{ trouble: r.trouble === null ? undefined : String(r.trouble), asked: !!r.asked },
    }));
  }

  /** It failed, or it is waiting for the person: kept, so the console can show it. */
  hold(scheduleId: number, what: WishKind, trouble: string, asked = false) {
    const state: WishState = asked ? 'waiting' : 'failed';
    this.#db
      .prepare('UPDATE schedule_wishes SET trouble = ?, asked = ?, state = ? WHERE schedule_id = ? AND what = ?')
      .run(trouble, Number(asked), state, scheduleId, what);
  }

  /** Retry or resend was clicked in the console: hands it to the service again. */
  retry(scheduleId: number, what: WishKind) {
    this.#db
      .prepare(
        `UPDATE schedule_wishes SET trouble = NULL, asked = 0, state = 'pending', at = ? WHERE schedule_id = ? AND what = ?`,
      )
      .run(Date.now(), scheduleId, what);
  }

  /**
   * Withdraw or ignore was clicked in the console: if a card was sent and the person is being waited for, the service
   * withdraws the card; otherwise it is simply deleted.
   */
  cancel(scheduleId: number, what: WishKind) {
    const row = this.#db
      .prepare('SELECT state, asked FROM schedule_wishes WHERE schedule_id = ? AND what = ?')
      .get(scheduleId, what);
    if (!row) return;
    if (row.state === 'waiting' || row.asked) {
      this.#db
        .prepare(`UPDATE schedule_wishes SET state = 'cancelling', trouble = NULL WHERE schedule_id = ? AND what = ?`)
        .run(scheduleId, what);
      return;
    }
    this.granted(scheduleId, what);
  }

  /**
   * Only changes the parameters of a running or waiting request (such as adding a model), without resetting state and
   * asked, so a withdrawn one is not revived and no second reminder is sent.
   */
  updateFor(scheduleId: number, what: WishKind, patch: Partial<WishFor>): boolean {
    const row = this.#db
      .prepare(
        `SELECT for_json FROM schedule_wishes WHERE schedule_id = ? AND what = ? AND state IN ('pending', 'waiting')`,
      )
      .get(scheduleId, what);
    if (!row) return false;
    const merged: WishFor = { ...(JSON.parse(String(row.for_json ?? '{}')) as WishFor), ...patch };
    this.#db
      .prepare(
        `UPDATE schedule_wishes SET for_json = ? WHERE schedule_id = ? AND what = ? AND state IN ('pending', 'waiting')`,
      )
      .run(JSON.stringify(merged), scheduleId, what);
    return true;
  }

  /** It is done or no longer needed. Without what, all of them. */
  granted(scheduleId: number, what?: WishKind) {
    this.#db
      .prepare('DELETE FROM schedule_wishes WHERE schedule_id = ?1 AND (?2 IS NULL OR what = ?2)')
      .run(scheduleId, what ?? null);
  }
}
