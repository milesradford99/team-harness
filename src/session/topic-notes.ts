// The state of notes in each thread: what was placed into the session at the start (the same for the whole thread), how
// the note directory looked last, and the original question.
import type { DatabaseSync } from 'node:sqlite';
import type { SessionNote, Workspace } from '../contracts/index.ts';

export interface TopicNoteState {
  workspace: Workspace;
  /** The note directory as the service last saw it. */
  notes: SessionNote[];
  /** Whose notes are in `personal/` now (`channel:id`). */
  personalOf: string | undefined;
  /** What the agent was sent in this thread's first turn; a comparison runs it again. */
  question: string;
  /** The latest note from this thread, which "turn this note into a team rule" refers to. */
  lastNote: number | undefined;
}

export class TopicNoteStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS topic_memory (
      thread_key TEXT PRIMARY KEY REFERENCES topics(thread_key),
      workspace_json TEXT NOT NULL,
      notes_json TEXT NOT NULL,
      personal_of TEXT,
      question TEXT NOT NULL,
      last_note INTEGER
    )`);
  }

  get(threadKey: string): TopicNoteState | undefined {
    const r = this.#db.prepare('SELECT * FROM topic_memory WHERE thread_key = ?').get(threadKey) as
      | Record<string, string | number | null>
      | undefined;
    return r
      ? {
          workspace: JSON.parse(String(r.workspace_json)) as Workspace,
          notes: JSON.parse(String(r.notes_json)) as SessionNote[],
          personalOf: r.personal_of === null ? undefined : String(r.personal_of),
          question: String(r.question),
          lastNote: r.last_note === null ? undefined : Number(r.last_note),
        }
      : undefined;
  }

  open(threadKey: string, workspace: Workspace, notes: SessionNote[], question: string) {
    this.#db
      .prepare('INSERT INTO topic_memory (thread_key, workspace_json, notes_json, question) VALUES (?, ?, ?, ?)')
      .run(threadKey, JSON.stringify(workspace), JSON.stringify(notes), question);
  }

  /** A new session: start over. */
  forget(threadKey: string) {
    this.#db.prepare('DELETE FROM topic_memory WHERE thread_key = ?').run(threadKey);
  }

  setPersonal(threadKey: string, who: string, notes: SessionNote[]) {
    this.#db
      .prepare('UPDATE topic_memory SET personal_of = ?, notes_json = ? WHERE thread_key = ?')
      .run(who, JSON.stringify(notes), threadKey);
  }

  setNotes(threadKey: string, notes: SessionNote[], lastNote: number | undefined) {
    this.#db
      .prepare('UPDATE topic_memory SET notes_json = ?, last_note = COALESCE(?, last_note) WHERE thread_key = ?')
      .run(JSON.stringify(notes), lastNote ?? null, threadKey);
  }
}
