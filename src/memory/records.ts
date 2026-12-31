// The service's own records: who taught each note, the original question, the hash of the content the service wrote to
// the repository, and comparison results.
// Anyone with write access can edit the files in the repository, so authorship is only taken from here (D-58).
import type { DatabaseSync } from 'node:sqlite';
import type { Identity } from '../contracts/index.ts';

export interface NoteRecord {
  id: number;
  path: string;
  /** Who taught it. Missing means someone added the file directly to the repository and its origin is unknown. */
  author: Identity | undefined;
  /** The last person who changed it through the service. */
  revisedBy: Identity | undefined;
  /**
   * The group it was recorded in (slug). Making a note global or limiting it to its group relies on this, so the origin
   * survives moves.
   */
  origin: string | undefined;
  /** The original question from the thread it was written in, used to run the comparison again. */
  question: string | undefined;
  /** The hash of the file content the service last saw. */
  hash: string;
  /** Someone edited the file in the repository directly, bypassing the service. */
  touched: boolean;
  /** Whether it can be used. A note added directly to the repository needs `/note on` from someone in a group first. */
  approved: boolean;
}

const who = (v: unknown): Identity | undefined => (v ? (JSON.parse(String(v)) as Identity) : undefined);

export class Records {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    // AUTOINCREMENT: numbers of deleted notes are never reused, so "note 3" mentioned in a group always means the same
    // note.
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        author_json TEXT,
        revised_json TEXT,
        origin TEXT,
        question TEXT,
        hash TEXT NOT NULL,
        touched INTEGER NOT NULL DEFAULT 0,
        approved INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS memory_comparisons (
        note_id INTEGER PRIMARY KEY REFERENCES memory_notes(id),
        body_hash TEXT NOT NULL,
        text TEXT NOT NULL,
        at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
  }

  all(): NoteRecord[] {
    const rows = this.#db.prepare('SELECT * FROM memory_notes ORDER BY id').all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      path: String(r.path),
      author: who(r.author_json),
      revisedBy: who(r.revised_json),
      origin: r.origin === null ? undefined : String(r.origin),
      question: r.question === null ? undefined : String(r.question),
      hash: String(r.hash),
      touched: !!r.touched,
      approved: !!r.approved,
    }));
  }

  /** The number the next note will get, needed for its file name. */
  nextId(): number {
    const r = this.#db.prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'memory_notes'`).get() as
      | { seq: number }
      | undefined;
    return Number(r?.seq ?? 0) + 1;
  }

  /** Adds a record or replaces it entirely. */
  put(r: NoteRecord) {
    this.#db
      .prepare(
        `INSERT INTO memory_notes (id, path, author_json, revised_json, origin, question, hash, touched, approved)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET path = excluded.path, author_json = excluded.author_json,
           revised_json = excluded.revised_json, origin = excluded.origin, question = excluded.question, hash = excluded.hash,
           touched = excluded.touched, approved = excluded.approved`,
      )
      .run(
        r.id,
        r.path,
        r.author ? JSON.stringify(r.author) : null,
        r.revisedBy ? JSON.stringify(r.revisedBy) : null,
        r.origin ?? null,
        r.question ?? null,
        r.hash,
        r.touched ? 1 : 0,
        r.approved ? 1 : 0,
      );
  }

  saveComparison(id: number, bodyHash: string, text: string) {
    this.#db
      .prepare('INSERT OR REPLACE INTO memory_comparisons (note_id, body_hash, text) VALUES (?, ?, ?)')
      .run(id, bodyHash, text);
  }

  comparison(id: number, bodyHash: string): string | undefined {
    const r = this.#db
      .prepare('SELECT text FROM memory_comparisons WHERE note_id = ? AND body_hash = ?')
      .get(id, bodyHash) as { text: string } | undefined;
    return r?.text;
  }
}
