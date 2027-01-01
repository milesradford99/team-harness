// Which tasks a person has started, and those they put off or pinned (D-96, D-98). How far a task is comes from its
// replies and is not stored again here.
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, ThreadRef } from '../contracts/index.ts';
import { ENDED } from './turn-kinds.ts';

/** One request of theirs in a thread. */
export interface Ask {
  threadKey: string;
  replyId: number;
  /** The number of the latest turn: a new turn means a new result. */
  basis: number;
  at: number;
}

export interface Later {
  basis: number;
  /** Milliseconds; 0 means when there is news. */
  until: number;
}

export class InboxStore {
  readonly #db: DatabaseSync;
  /**
   * The last turn that existed when this was first used: everything that stopped before counts as settled, otherwise
   * hundreds would pop up on the day of the update.
   */
  #from = 0;

  constructor(db: DatabaseSync, on: boolean) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS inbox_later (
      person TEXT NOT NULL,
      item TEXT NOT NULL,
      basis INTEGER NOT NULL,
      until INTEGER NOT NULL,
      PRIMARY KEY (person, item)
    );
    CREATE TABLE IF NOT EXISTS inbox_pins (person TEXT NOT NULL, thread_key TEXT NOT NULL, PRIMARY KEY (person, thread_key));
    CREATE TABLE IF NOT EXISTS inbox_settled (reply_id INTEGER PRIMARY KEY, basis INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS inbox_start (turn INTEGER NOT NULL)`);
    this.enable(on);
  }

  /**
   * on: the task page is enabled. While it is disabled there is nowhere to click "Got it", so after enabling it again
   * the count starts from then.
   */
  enable(on: boolean) {
    this.#db.exec(
      on
        ? 'INSERT INTO inbox_start SELECT COALESCE(max(id), 0) FROM turns WHERE NOT EXISTS (SELECT 1 FROM inbox_start)'
        : 'DELETE FROM inbox_start',
    );
    this.#from = Number(this.#db.prepare('SELECT turn FROM inbox_start').get()?.turn ?? 0);
  }

  /** This one had already stopped before it was first used. */
  old = (basis: number): boolean => basis <= this.#from;

  /**
   * Their requests in all threads or in this one, newest first. What is said in the main chat belongs to the front and
   * is not a task.
   */
  asks(who: Identity, threadKey?: string): Ask[] {
    const rows = this.#db
      .prepare(
        `SELECT thread_key, COALESCE(reply_id, id) AS reply, max(id) AS basis,
                max(COALESCE(ended_at, started_at, created_at)) AS at
         FROM turns WHERE status != 'joined' AND message_id NOT LIKE '${ENDED}%'
           AND json_extract(commander_json, '$.channel') = ? AND json_extract(commander_json, '$.id') = ?
           AND json_extract(thread_json, '$.thread') != '' ${threadKey === undefined ? '' : 'AND thread_key = ?'}
         GROUP BY thread_key, reply ORDER BY reply DESC`,
      )
      .all(who.channel, who.id, ...(threadKey === undefined ? [] : [threadKey]));
    return rows.map((r) => ({
      threadKey: String(r.thread_key),
      replyId: Number(r.reply),
      basis: Number(r.basis),
      at: Date.parse(String(r.at)),
    }));
  }

  /**
   * In which groups' main chats they have spoken to the bot directly, most recent first. Topic groups have no main chat
   * and are not included.
   */
  mains(who: Identity): ThreadRef[] {
    const rows = this.#db
      .prepare(
        `SELECT thread_json FROM turns
         WHERE json_extract(commander_json, '$.channel') = ? AND json_extract(commander_json, '$.id') = ?
           AND json_extract(thread_json, '$.thread') = '' AND json_extract(thread_json, '$.private') IS NULL
         GROUP BY json_extract(thread_json, '$.space'), json_extract(thread_json, '$.bot') ORDER BY max(id) DESC`,
      )
      .all(who.channel, who.id);
    return rows.map((r) => JSON.parse(String(r.thread_json)) as ThreadRef);
  }

  /**
   * Requests that were settled when last looked at without anyone clicking, mostly because the pull request was merged,
   * and the turn that was about. The platform is not asked about them again each time the service starts.
   */
  settled(): Map<number, number> {
    const rows = this.#db.prepare('SELECT reply_id, basis FROM inbox_settled').all();
    return new Map(rows.map((r) => [Number(r.reply_id), Number(r.basis)]));
  }

  settle({ replyId, basis }: Ask) {
    this.#db.prepare('INSERT OR REPLACE INTO inbox_settled VALUES (?, ?)').run(replyId, basis);
  }

  pins(person: string): Set<string> {
    const rows = this.#db.prepare('SELECT thread_key FROM inbox_pins WHERE person = ?').all(person);
    return new Set(rows.map((r) => String(r.thread_key)));
  }

  pin(person: string, threadKey: string, on: boolean) {
    const sql = on
      ? 'INSERT OR IGNORE INTO inbox_pins VALUES (?, ?)'
      : 'DELETE FROM inbox_pins WHERE person = ? AND thread_key = ?';
    this.#db.prepare(sql).run(person, threadKey);
  }

  later(person: string): Map<string, Later> {
    const rows = this.#db.prepare('SELECT item, basis, until FROM inbox_later WHERE person = ?').all(person);
    return new Map(rows.map((r) => [String(r.item), { basis: Number(r.basis), until: Number(r.until) }]));
  }

  putOff(person: string, item: string, { basis, until }: Later) {
    this.#db.prepare('INSERT OR REPLACE INTO inbox_later VALUES (?, ?, ?, ?)').run(person, item, basis, until);
  }

  bringBack(person: string, item: string) {
    this.#db.prepare('DELETE FROM inbox_later WHERE person = ? AND item = ?').run(person, item);
  }
}
