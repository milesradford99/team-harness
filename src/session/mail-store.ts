// Messages between tasks (D-69): who sent what to whom, and whether it was read. Unread ones stay, even across restarts
// of the service.
import type { DatabaseSync } from 'node:sqlite';
import type { Identity } from '../contracts/index.ts';

export interface Letter {
  id: number;
  from: number;
  to: number;
  /** The requester of the sender's turn at the time. */
  sender: Identity;
  text: string;
  at: number;
}

export class MailStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS task_messages (
      id INTEGER PRIMARY KEY,
      from_task INTEGER NOT NULL REFERENCES tasks(id),
      to_task INTEGER NOT NULL REFERENCES tasks(id),
      sender_json TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      read_at INTEGER
    )`);
  }

  add(from: number, to: number, sender: Identity, text: string) {
    this.#db
      .prepare('INSERT INTO task_messages (from_task, to_task, sender_json, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(from, to, JSON.stringify(sender), text, Date.now());
  }

  /** What a task has not read yet, oldest first. */
  unread(to: number): Letter[] {
    const rows = this.#db.prepare('SELECT * FROM task_messages WHERE to_task = ? AND read_at IS NULL ORDER BY id');
    return rows.all(to).map((r) => ({
      id: Number(r.id),
      from: Number(r.from_task),
      to: Number(r.to_task),
      sender: JSON.parse(String(r.sender_json)) as Identity,
      text: String(r.text),
      at: Number(r.created_at),
    }));
  }

  read(id: number) {
    this.#db.prepare('UPDATE task_messages SET read_at = ? WHERE id = ?').run(Date.now(), id);
  }

  /** How many were sent after since; with to, only those sent to it. */
  sent(from: number, since: number, to?: number): number {
    const r = this.#db
      .prepare(
        `SELECT count(*) AS n FROM task_messages WHERE from_task = ?1 AND created_at >= ?2 AND (?3 IS NULL OR to_task = ?3)`,
      )
      .get(from, since, to ?? null);
    return Number(r?.n);
  }
}
