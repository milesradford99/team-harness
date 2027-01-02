// Tool calls of agents that did not work, one row each (D-136). They are written down while the turn runs: looking for
// them in the agents' transcripts later would mean reading hundreds of megabytes.
import type { DatabaseSync } from 'node:sqlite';

/** Problems are only looked at for the last days; older rows are of no use. */
const KEPT_MS = 30 * 24 * 3600_000;
const MAX_SAID = 1000;

export interface ToolError {
  turnId: number;
  tool: string;
  /** What the service's own tool answered; empty for others. */
  said: string;
  at: number;
}

export class ToolErrors {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS tool_errors (
      id INTEGER PRIMARY KEY, turn_id INTEGER NOT NULL, tool TEXT NOT NULL, said TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tool_errors_by_time ON tool_errors (at);`);
  }

  add(turnId: number, tool: string, said: string) {
    const now = Date.now();
    this.#db.prepare('DELETE FROM tool_errors WHERE at < ?').run(now - KEPT_MS);
    this.#db
      .prepare('INSERT INTO tool_errors (turn_id, tool, said, at) VALUES (?, ?, ?, ?)')
      .run(turnId, tool, said.slice(0, MAX_SAID), now);
  }

  since(since: number): ToolError[] {
    const rows = this.#db.prepare('SELECT * FROM tool_errors WHERE at > ? ORDER BY id').all(since);
    return rows.map((r) => ({
      ...{ turnId: Number(r.turn_id), tool: String(r.tool), said: String(r.said), at: Number(r.at) },
    }));
  }
}
