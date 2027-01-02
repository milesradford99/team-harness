// The tables for computers: who can connect one, which ones are paired, and which task got the confirmation of the
// owner. Changes made by the admin console, another process, take effect in the service within two seconds.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, IdentityKey } from '../contracts/index.ts';
import { fingerprint } from './certificate.ts';

export const keyOf = (i: Identity): IdentityKey => `${i.channel}:${i.id}`;

export interface Paired {
  id: string;
  owner: Identity;
  name: string;
  system: string;
  cert: string;
  fingerprint: string;
  pairedAt: number;
  /** When it was last seen connected; 0 if never. */
  seenAt: number;
  /** When the owner allowed every task from their private chat to use it (D-134); 0 if they did not. */
  alwaysAt: number;
}

export interface Permitted {
  person: IdentityKey;
  name: string;
  /** asked: waiting for an admin. */
  state: 'asked' | 'allowed' | 'refused';
  by: IdentityKey;
  at: number;
}

/** After the owner confirmed, the task can use it for a day; after that they are asked again. */
const USE_MS = 24 * 3600_000;
/**
 * The service records this every two seconds while it is connected; without a record for this long it is not connected.
 */
export const SEEN_MS = 10_000;

export class ComputerStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS computer_people (
        person TEXT PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS computers (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, owner_json TEXT NOT NULL, name TEXT NOT NULL, system TEXT NOT NULL,
        cert TEXT NOT NULL, paired_at INTEGER NOT NULL, seen_at INTEGER NOT NULL DEFAULT 0,
        removed_at INTEGER, removed_by TEXT
      );
      CREATE TABLE IF NOT EXISTS computer_uses (
        session_key TEXT PRIMARY KEY, computer TEXT NOT NULL, said TEXT NOT NULL, at INTEGER NOT NULL
      );
    `);
    const has = db.prepare(`SELECT 1 FROM pragma_table_info('computers') WHERE name = 'always_at'`).get();
    if (!has) db.exec('ALTER TABLE computers ADD COLUMN always_at INTEGER NOT NULL DEFAULT 0');
  }

  permission(person: IdentityKey): Permitted | undefined {
    const r = this.#db.prepare('SELECT * FROM computer_people WHERE person = ?').get(person);
    return r as unknown as Permitted | undefined;
  }

  people = () => this.#db.prepare('SELECT * FROM computer_people ORDER BY at DESC').all() as unknown as Permitted[];

  permit(person: IdentityKey, name: string, state: Permitted['state'], by: IdentityKey) {
    this.#db
      .prepare('INSERT OR REPLACE INTO computer_people (person, name, state, by, at) VALUES (?, ?, ?, ?, ?)')
      .run(person, name, state, by, Date.now());
  }

  /** Revokes the right to connect, and unpairs their computers with it. */
  revoke(person: IdentityKey, by: IdentityKey) {
    this.#db.prepare('DELETE FROM computer_people WHERE person = ?').run(person);
    this.#db
      .prepare('UPDATE computers SET removed_at = ?, removed_by = ? WHERE owner = ? AND removed_at IS NULL')
      .run(Date.now(), by, person);
  }

  add(owner: Identity, c: { name: string; system: string; cert: string }): Paired {
    const id = randomBytes(6).toString('hex');
    // Two computers of the same person cannot have the same name, or "use my computer" would be ambiguous.
    const names = new Set(this.of(keyOf(owner)).map((x) => x.name));
    let name = c.name;
    for (let n = 2; names.has(name); n++) name = `${c.name} ${n}`;
    this.#db
      .prepare(
        'INSERT INTO computers (id, owner, owner_json, name, system, cert, paired_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, keyOf(owner), JSON.stringify(owner), name, c.system, c.cert, Date.now());
    return this.byId(id) as Paired;
  }

  /** Paired and not unpaired since. */
  all = () => this.#read('removed_at IS NULL ORDER BY paired_at');
  of = (owner: IdentityKey) => this.#read('removed_at IS NULL AND owner = ? ORDER BY paired_at', owner);
  byId = (id: string): Paired | undefined => this.#read('removed_at IS NULL AND id = ?', id)[0];

  remove(id: string, by: IdentityKey) {
    this.#db.prepare('UPDATE computers SET removed_at = ?, removed_by = ? WHERE id = ?').run(Date.now(), by, id);
  }

  /** Lasting permission for tasks from the owner's private chat. It goes away with the pairing. */
  setAlways(id: string, on: boolean) {
    this.#db.prepare('UPDATE computers SET always_at = ? WHERE id = ?').run(on ? Date.now() : 0, id);
  }

  seen(id: string, at: number) {
    this.#db.prepare('UPDATE computers SET seen_at = ? WHERE id = ?').run(at, id);
  }

  /** What the owner said about this task; undefined if nothing, or after a day. */
  use(sessionKey: string, computer: string): 'yes' | 'no' | undefined {
    const r = this.#db
      .prepare('SELECT said FROM computer_uses WHERE session_key = ? AND computer = ? AND at > ?')
      .get(sessionKey, computer, Date.now() - USE_MS);
    return r?.said === 'yes' || r?.said === 'no' ? r.said : undefined;
  }

  /**
   * Which computer this task is waiting for a confirmation on. offered: the card also offered to allow every later task
   * from the private chat.
   */
  asked(sessionKey: string): { computer: Paired; offered: boolean } | undefined {
    const r = this.#db
      .prepare("SELECT computer, said FROM computer_uses WHERE session_key = ? AND said IN ('asked', 'offered')")
      .get(sessionKey);
    const computer = r && this.byId(String(r.computer));
    return computer && { computer, offered: r.said === 'offered' };
  }

  setUse(sessionKey: string, computer: string, said: 'asked' | 'offered' | 'yes' | 'no') {
    this.#db
      .prepare('INSERT OR REPLACE INTO computer_uses (session_key, computer, said, at) VALUES (?, ?, ?, ?)')
      .run(sessionKey, computer, said, Date.now());
  }

  /** A refusal only applies that one time; it asks again the next time it is needed. */
  forgetUse(sessionKey: string) {
    this.#db.prepare('DELETE FROM computer_uses WHERE session_key = ?').run(sessionKey);
  }

  #read(where: string, ...params: string[]): Paired[] {
    const rows = this.#db.prepare(`SELECT * FROM computers WHERE ${where}`).all(...params);
    return rows.map((r) => ({
      id: String(r.id),
      owner: JSON.parse(String(r.owner_json)) as Identity,
      name: String(r.name),
      system: String(r.system),
      cert: String(r.cert),
      fingerprint: fingerprint(String(r.cert)),
      pairedAt: Number(r.paired_at),
      seenAt: Number(r.seen_at),
      alwaysAt: Number(r.always_at),
    }));
  }
}
