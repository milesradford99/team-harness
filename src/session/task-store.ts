// Tasks started by the front: which main chat they belong to, which thread they have, and their names (D-69). How far
// they are comes from turns and replies and is not stored again.
import type { DatabaseSync } from 'node:sqlite';
import { addColumns } from './schema.ts';
import { placeRange } from './thread-key.ts';
import { ASKED, ENDED } from './turn-kinds.ts';

export interface Task {
  /** The task number people and agents use. */
  id: number;
  /**
   * The threadKey of the main chat, that is, of the front that started it. Other bots in the same chat can see it too
   * (D-108).
   */
  frontKey: string;
  threadKey: string;
  title: string;
  /**
   * On which of the requester's computers it runs (D-85); missing if on the service's own machine. Fixed once decided.
   */
  computer: string | undefined;
  /** Not started by what the requester said in the chat: the lasting permission for the computer does not cover it. */
  unheard: boolean;
  /** The line in the main chat: which message it is and which status it shows now. */
  ref: string | undefined;
  shown: string | undefined;
}

/** A turn the front has seen, and how it was then (task-changes.ts). */
export interface SeenRound {
  /** How far it was, as the number of the last turn: with the same status one can still see that it ran again. */
  turn: number;
  status: string;
  /** How many things people said directly in the thread have been seen. */
  words: number;
}

/** The tasks of a chat, whichever bot started them (D-108). */
const IN_CHAT = 'front_key >= ? AND front_key < ?';
/** How many the list shows at most, newest first; those without activity for too long are not listed. */
const MAX_LISTED = 20;

export class TaskStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      front_key TEXT NOT NULL,
      thread_key TEXT UNIQUE,
      title TEXT NOT NULL,
      ref TEXT,
      shown TEXT
    )`);
    // Which turns of tasks the front has seen in its present session, and how they were then (task-changes.ts).
    db.exec('CREATE TABLE IF NOT EXISTS front_seen (front_key TEXT PRIMARY KEY, rounds_json TEXT NOT NULL)');
    addColumns(db, 'tasks', { ref: 'TEXT', shown: 'TEXT', computer: 'TEXT', unheard: 'INTEGER' });
  }

  /** Reserves a number first; open follows once the thread exists. */
  add(frontKey: string, title: string, computer?: string, unheard = false): number {
    const r = this.#db
      .prepare('INSERT INTO tasks (front_key, title, computer, unheard) VALUES (?, ?, ?, ?)')
      .run(frontKey, title, computer ?? null, Number(unheard));
    return Number(r.lastInsertRowid);
  }

  open(id: number, threadKey: string, ref: string) {
    this.#db.prepare('UPDATE tasks SET thread_key = ?, ref = ? WHERE id = ?').run(threadKey, ref, id);
  }

  show(id: number, status: string) {
    this.#db.prepare('UPDATE tasks SET shown = ? WHERE id = ?').run(status, id);
  }

  /** Which task's line a message in the channel is (ref is the message id, or ends with it). */
  byMessage(message: string): Task | undefined {
    return this.#tasks(`(ref = ?1 OR substr(ref, -length(?1) - 1) = ':' || ?1)`, message)[0];
  }

  /** The task of a thread; missing if the front did not start it. */
  at(threadKey: string): Task | undefined {
    return this.#tasks('thread_key = ?', threadKey)[0];
  }

  byId(id: number): Task | undefined {
    return this.#tasks('id = ?', id)[0];
  }

  /** A task of this chat; those of other chats are treated as if they did not exist. */
  get(frontKey: string, id: number): Task | undefined {
    return this.#tasks(`${IN_CHAT} AND id = ?`, ...placeRange(frontKey), id)[0];
  }

  /** Running ones and those with activity since since, newest first. */
  recent(frontKey: string, since: Date): Task[] {
    return this.#tasks(
      `${IN_CHAT} AND EXISTS (SELECT 1 FROM turns t WHERE t.thread_key = tasks.thread_key AND
         (t.status IN ('pending', 'running', 'held') OR COALESCE(t.ended_at, t.created_at) > ?))
       ORDER BY (SELECT max(id) FROM turns t WHERE t.thread_key = tasks.thread_key) DESC LIMIT ${MAX_LISTED}`,
      ...placeRange(frontKey),
      since.toISOString(),
    );
  }

  /** All tasks of this chat, those with recent activity first. */
  all(frontKey: string): Task[] {
    const latest = '(SELECT max(id) FROM turns t WHERE t.thread_key = tasks.thread_key)';
    return this.#tasks(`${IN_CHAT} ORDER BY ${latest} DESC`, ...placeRange(frontKey));
  }

  /**
   * In a task's thread every bot has its own conversation: the one running the task, and others that were mentioned
   * there.
   */
  threads(threadKey: string): string[] {
    const sql = 'SELECT DISTINCT thread_key FROM turns WHERE thread_key >= ? AND thread_key < ?';
    const rows = this.#db.prepare(sql).all(...placeRange(threadKey));
    return rows.map((r) => String(r.thread_key));
  }

  /**
   * Every request in a task's thread, whichever bot it was for: its replyId, those with recent activity last. since:
   * only those with activity after it.
   */
  rounds(threadKey: string, since = new Date(0)): number[] {
    const rows = this.#db
      .prepare(
        `SELECT COALESCE(reply_id, id) AS round FROM turns WHERE thread_key >= ? AND thread_key < ? GROUP BY round
         HAVING max(COALESCE(ended_at, created_at)) > ? ORDER BY max(id)`,
      )
      .all(...placeRange(threadKey), since.toISOString());
    return rows.map((r) => Number(r.round));
  }

  /**
   * When a turn started: when the person spoke or the front handed it over. ran: it was continued later (a restart, a
   * result, a retry), and when it last started running.
   */
  times(round: number): { at: number; ran?: number } {
    const sql = `SELECT (SELECT created_at FROM turns WHERE id = ?1) AS at,
                        (SELECT max(started_at) FROM turns WHERE reply_id = ?1) AS ran`;
    const r = this.#db.prepare(sql).get(round);
    return { at: Date.parse(String(r?.at)), ...(r?.ran ? { ran: Date.parse(String(r.ran)) } : {}) };
  }

  /** When the task's own conversation stopped; missing if it is running or queued. */
  stoppedAt(threadKey: string): number | undefined {
    const sql = `SELECT max(ended_at) AS at, sum(status IN ('pending', 'running', 'held')) AS busy
                 FROM turns WHERE thread_key = ?`;
    const r = this.#db.prepare(sql).get(threadKey);
    return r?.at && !r.busy ? Date.parse(String(r.at)) : undefined;
  }

  /** The notice that tells the front about this turn of the task (task-notices.ts). */
  noticeOf(turnId: number): number | undefined {
    const ids = [`${ASKED}${turnId}`, `${ENDED}${turnId}`, `${ENDED}${turnId}:wait`];
    const r = this.#db.prepare('SELECT max(id) AS id FROM turns WHERE message_id IN (?, ?, ?)').get(...ids);
    return r?.id == null ? undefined : Number(r.id);
  }

  /** The notice that last told the front about questions in this request of a task. */
  askedBy(replyId: number): number | undefined {
    const asked = `SELECT '${ASKED}' || id FROM turns WHERE id = ?1 OR reply_id = ?1`;
    const r = this.#db.prepare(`SELECT max(id) AS id FROM turns WHERE message_id IN (${asked})`).get(replyId);
    return r?.id == null ? undefined : Number(r.id);
  }

  seen(frontKey: string): Record<string, SeenRound> {
    const r = this.#db.prepare('SELECT rounds_json FROM front_seen WHERE front_key = ?').get(frontKey);
    return r ? (JSON.parse(String(r.rounds_json)) as Record<string, SeenRound>) : {};
  }

  see(frontKey: string, rounds: Record<string, SeenRound>) {
    this.#db.prepare('INSERT OR REPLACE INTO front_seen VALUES (?, ?)').run(frontKey, JSON.stringify(rounds));
  }

  #tasks(where: string, ...params: (string | number)[]): Task[] {
    const rows = this.#db.prepare(`SELECT * FROM tasks WHERE thread_key IS NOT NULL AND ${where}`).all(...params);
    return rows.map((r) => ({
      id: Number(r.id),
      frontKey: String(r.front_key),
      threadKey: String(r.thread_key),
      title: String(r.title),
      computer: r.computer ? String(r.computer) : undefined,
      unheard: !!r.unheard,
      ref: r.ref ? String(r.ref) : undefined,
      shown: r.shown ? String(r.shown) : undefined,
    }));
  }
}
