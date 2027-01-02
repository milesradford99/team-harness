// The messages that start runs of scheduled tasks (D-135): every message counts once per task, and one without a run
// is still waiting to be looked at.
import type { DatabaseSync } from 'node:sqlite';
import type { HistoryMessage } from '../contracts/index.ts';

export interface Arrival {
  message: string;
  sender: string;
  text: string;
  /** When it was sent, in milliseconds. */
  at: number;
}

export class ScheduleMessageStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS schedule_messages (
      schedule_id INTEGER NOT NULL, message_id TEXT NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
      at INTEGER NOT NULL, run_id INTEGER,
      PRIMARY KEY (schedule_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS schedule_messages_by_run ON schedule_messages (run_id)`);
  }

  /** The channel may deliver the same one again. */
  add(scheduleId: number, { id, sender, text, at }: HistoryMessage & { at: number }) {
    this.#db
      .prepare('INSERT OR IGNORE INTO schedule_messages VALUES (?, ?, ?, ?, ?, NULL)')
      .run(scheduleId, id, sender.name, text, at);
  }

  /** Not looked at by any run yet, oldest first. */
  waiting = (scheduleId: number): Arrival[] => this.#list('schedule_id = ? AND run_id IS NULL', scheduleId);
  /** Those this run was started for or that it read on the way. */
  of = (runId: number): Arrival[] => this.#list('run_id = ?', runId);

  give(scheduleId: number, messages: string[], runId: number) {
    const set = this.#db.prepare('UPDATE schedule_messages SET run_id = ? WHERE schedule_id = ? AND message_id = ?');
    for (const m of messages) set.run(runId, scheduleId, m);
  }

  #list(where: string, id: number): Arrival[] {
    const rows = this.#db.prepare(`SELECT * FROM schedule_messages WHERE ${where} ORDER BY at, message_id`).all(id);
    return rows.map((r) => ({
      ...{ message: String(r.message_id), sender: String(r.sender) },
      ...{ text: String(r.text), at: Number(r.at) },
    }));
  }
}
