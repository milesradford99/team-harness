// The two main tables of the session layer: threads and turns. Columns added later are added to old data directories.
import type { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * history_cursor: how far the context was read (D-51); repos_json: repositories placed in advance (D-60); agent: which
 * agent the session id belongs to, empty means Claude Code (D-63);
 * files: files received or to be sent may still be there (kept) or were deleted after expiring (expired), empty means
 * none (D-74); recycled_at: when the working directory was recycled (D-75), cleared when it is used again;
 * supplement_json: the group's instructions this session has (D-128);
 * chosen_json: whether to continue a long conversation after a long pause or start a new one (D-130);
 * past_json: conversations of this thread that were replaced by a new one (D-130);
 * basis, renewed_at: for the front, what this session was based on and when it started (D-69).
 * The column claude_session_id got its name when there was only Claude Code; it stays, so old data directories keep
 * working.
 */
const TOPIC_COLUMNS = [
  ...['history_cursor', 'repos_json', 'agent', 'files', 'recycled_at'],
  ...['basis', 'renewed_at', 'supplement_json', 'chosen_json', 'past_json'],
];
/**
 * reply_id: which request it belongs to (D-61), empty for the request's first turn; brief_json: the context that came
 * with the command (D-69); not_before: its turn does not come before this moment in milliseconds (retries.ts), empty
 * means any time; waits_account: it is waiting for the account's quota (D-105).
 */
const TURN_COLUMNS = {
  reply_id: 'INTEGER',
  attachments_json: 'TEXT',
  brief_json: 'TEXT',
  not_before: 'INTEGER',
  waits_account: 'INTEGER',
};

export function migrate(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS topics (
      thread_key TEXT PRIMARY KEY,
      session_key TEXT NOT NULL UNIQUE,
      claude_session_id TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS turns (
      id INTEGER PRIMARY KEY,
      thread_key TEXT NOT NULL REFERENCES topics(thread_key),
      message_id TEXT NOT NULL,
      thread_json TEXT NOT NULL,
      commander_json TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      started_at TEXT,
      ended_at TEXT,
      UNIQUE (thread_key, message_id)
    );
    CREATE INDEX IF NOT EXISTS turns_by_status ON turns (status, thread_key, id);
  `);
  addColumns(db, 'topics', Object.fromEntries(TOPIC_COLUMNS.map((c) => [c, 'TEXT'])));
  addColumns(db, 'turns', TURN_COLUMNS);
  // The card of a request is made from all of its turns.
  db.exec('CREATE INDEX IF NOT EXISTS turns_by_reply ON turns (reply_id)');
}

/** Columns added later; added to old data directories that lack them. */
export function addColumns(db: DatabaseSync, table: string, columns: Record<string, string>) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  for (const [name, type] of Object.entries(columns)) {
    if (!cols.some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

/**
 * Prepares a statement once and keeps it. For those a list runs for every entry: preparing takes as long as running.
 * The text must not contain values, or there would be no end to them.
 */
export function prepared(db: DatabaseSync): (sql: string) => StatementSync {
  const ready = new Map<string, StatementSync>();
  return (sql) => {
    const s = ready.get(sql) ?? db.prepare(sql);
    ready.set(sql, s);
    return s;
  };
}

/**
 * Either everything is written or nothing: if the service stops in between, no half is left. Nothing inside may wait.
 */
export function atomic<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
