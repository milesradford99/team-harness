// How each request's card is stored (D-61): its current state, which message in the channel it is, and those that stay
// in the thread without updates.
import type { DatabaseSync } from 'node:sqlite';
import { newView, type ReplyView } from './reply-view.ts';

/**
 * ref is the message id, or ends with `:<message id>` (contracts/channel.ts). Looking up the last part first can use
 * the index.
 */
const lastPart = (x: string) => `replace(${x}, rtrim(${x}, replace(${x}, ':', '')), '')`;
const IS_MESSAGE = `${lastPart('ref')} = ${lastPart('?1')} AND (ref = ?1 OR substr(ref, -length(?1) - 1) = ':' || ?1)`;

const count = (list: string) => `COALESCE(json_array_length(view_json, '$.${list}'), 0)`;
/** Running, or waiting for someone or something. */
const BUSY = `view_json ->> '$.phase' != 'ended' OR ${count('waits')} + ${count('watching')} > 0`;
/** What kindOf (inbox-kinds.ts) counts as done without asking about the pull request. */
const SETTLED = `view_json ->> '$.phase' = 'refused' OR view_json ->> '$.phase' = 'ended' AND
  (view_json ->> '$.ending.how' = 'stopped' OR view_json ->> '$.seen' AND NOT (${BUSY}))`;

/** A card: its current state and which message in the channel it is on; without a ref it was never sent. */
export interface Kept {
  view: ReplyView;
  ref: string | undefined;
}

export class ReplyStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS replies (
      id INTEGER PRIMARY KEY REFERENCES turns(id),
      ref TEXT,
      view_json TEXT NOT NULL,
      shown INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS past_replies (ref TEXT PRIMARY KEY, id INTEGER NOT NULL, said TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS replies_by_message ON replies (${lastPart('ref')});
    CREATE INDEX IF NOT EXISTS past_replies_by_message ON past_replies (${lastPart('ref')});
    CREATE INDEX IF NOT EXISTS past_replies_by_id ON past_replies (id);
    CREATE INDEX IF NOT EXISTS replies_unsettled ON replies ((${BUSY})) WHERE (${SETTLED}) IS NOT TRUE`);
  }

  load(id: number): Kept {
    const r = this.#db.prepare('SELECT ref, view_json FROM replies WHERE id = ?').get(id);
    if (!r) return { view: newView(), ref: undefined };
    // Those stored by older versions may lack fields added later; fill in the initial values.
    return {
      view: { ...newView(), ...(JSON.parse(String(r.view_json)) as Partial<ReplyView>) },
      ref: r.ref ? String(r.ref) : undefined,
    };
  }

  /** shown: the current state has been delivered. */
  save(id: number, { view, ref }: Kept, shown: boolean) {
    this.#db
      .prepare('INSERT OR REPLACE INTO replies (id, ref, view_json, shown) VALUES (?, ?, ?, ?)')
      .run(id, ref ?? null, JSON.stringify(view), Number(shown));
  }

  /** This message stays in the thread and is no longer updated. said: what it said. */
  keep(ref: string, id: number, said: string) {
    this.#db.prepare('INSERT OR REPLACE INTO past_replies VALUES (?, ?, ?)').run(ref, id, said);
  }

  asking(threadKey: string): number[] {
    const sql = `SELECT r.id FROM replies r JOIN turns t ON t.id = r.id
                 WHERE t.thread_key = ? AND view_json -> '$.asking' IS NOT NULL`;
    return this.#db
      .prepare(sql)
      .all(threadKey)
      .map((r) => Number(r.id));
  }

  /** Those that are not settled, and whether they are running or waiting. Read from the index alone. */
  unsettled(): Map<number, boolean> {
    const sql = `SELECT id, (${BUSY}) AS busy FROM replies WHERE (${SETTLED}) IS NOT TRUE`;
    return new Map(
      this.#db
        .prepare(sql)
        .all()
        .map((r) => [Number(r.id), !!r.busy]),
    );
  }

  /** Those waiting for someone. */
  withWaits = (): number[] => this.#ids(`json_array_length(view_json, '$.waits') > 0`);

  /** Those whose state has not been delivered. */
  unshown = (): number[] => this.#ids('shown = 0');

  #ids(where: string): number[] {
    const rows = this.#db.prepare(`SELECT id FROM replies WHERE ${where}`).all();
    return rows.map((r) => Number(r.id));
  }

  byMessage(message: string): number | undefined {
    const find = (table: string) => this.#db.prepare(`SELECT id FROM ${table} WHERE ${IS_MESSAGE}`).get(message);
    const r = find('replies') ?? find('past_replies');
    return r && Number(r.id);
  }

  /** What a message that is no longer updated said; missing for one that still is. */
  said(message: string): string | undefined {
    const r = this.#db.prepare(`SELECT said FROM past_replies WHERE ${IS_MESSAGE}`).get(message);
    return r && String(r.said);
  }

  /** The answers in those that are no longer updated, newest first. */
  answers(id: number): string[] {
    const sql = `SELECT said FROM past_replies WHERE id = ? AND said != '' ORDER BY rowid DESC`;
    return this.#db
      .prepare(sql)
      .all(id)
      .map((r) => String(r.said));
  }
}
