// Two tables (D-96): sign-in links not used yet, and devices that are signed in. The key decides who it is, whatever
// the request says (INV-20).
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, ThreadRef } from '../contracts/index.ts';
import { hex, ID_BYTES, KEY_BYTES, random } from './seal.ts';

/**
 * Against links left in the chat being found by someone else later. Long enough to switch over from the chat and open
 * it; once expired, sending /tasks again gives a new one.
 */
export const LINK_MS = 10 * 60_000;
/**
 * Against phones that were lost or replaced without anyone remembering to sign out. The usual period of websites; after
 * it the page says how to sign in again.
 */
export const IDLE_MS = 30 * 24 * 3600_000;
/** This precision is enough for when it was last used, so not every refresh of the list writes to the database. */
const TOUCH_MS = 60 * 60_000;

export interface Holder {
  who: Identity;
  /** Their private chat with the bot: new tasks start there, and sign-ins on new devices are announced there. */
  room: ThreadRef;
}
export interface Device extends Holder {
  id: string;
  key: Uint8Array;
}
/** For the admin console, without the key. */
export interface SignedIn {
  id: string;
  who: Identity;
  name: string;
  signedInAt: number;
  seenAt: number;
}

type Row = Record<string, string | number | Uint8Array>;
const personOf = (who: Identity) => `${who.channel}:${who.id}`;
const holderOf = (r: Row): Holder => ({
  who: JSON.parse(r.who_json as string),
  room: JSON.parse(r.room_json as string),
});

export class TaskPageStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_page_links (
        id TEXT PRIMARY KEY, key BLOB NOT NULL, who_json TEXT NOT NULL, room_json TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS task_page_devices (
        id TEXT PRIMARY KEY, key BLOB NOT NULL, person TEXT NOT NULL, who_json TEXT NOT NULL, room_json TEXT NOT NULL,
        name TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
      );`);
  }

  /** A new link. Earlier ones that were not used are invalidated, so only the latest one ever works. */
  invite(who: Identity, room: ThreadRef): { id: string; key: Uint8Array } {
    const link = { id: hex(random(ID_BYTES)), key: random(KEY_BYTES) };
    this.#dropLinks(personOf(who));
    this.#db
      .prepare('INSERT INTO task_page_links (id, key, who_json, room_json, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(link.id, link.key, JSON.stringify(who), JSON.stringify(room), this.#now() + LINK_MS);
    return link;
  }

  link(id: string): Device | undefined {
    const r = this.#db.prepare('SELECT * FROM task_page_links WHERE id = ? AND expires_at > ?').get(id, this.#now());
    return r && { id, key: r.key as Uint8Array, ...holderOf(r as Row) };
  }

  /** Uses up a link and signs in a device. false if the link was already used. */
  enroll(link: Device, device: { id: string; key: Uint8Array; name: string }): boolean {
    if (!this.#db.prepare('DELETE FROM task_page_links WHERE id = ?').run(link.id).changes) return false;
    const now = this.#now();
    this.#db
      .prepare(
        'INSERT INTO task_page_devices (id, key, person, who_json, room_json, name, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        ...([device.id, device.key, personOf(link.who)] as const),
        ...([JSON.stringify(link.who), JSON.stringify(link.room), device.name, now, now] as const),
      );
    return true;
  }

  /** A device that is signed in and not expired; also notes that it was just used. */
  device(id: string): Device | undefined {
    const now = this.#now();
    const r = this.#db.prepare('SELECT * FROM task_page_devices WHERE id = ? AND seen_at > ?').get(id, now - IDLE_MS);
    if (!r) return undefined;
    if (now - Number(r.seen_at) > TOUCH_MS)
      this.#db.prepare('UPDATE task_page_devices SET seen_at = ? WHERE id = ?').run(now, id);
    return { id, key: r.key as Uint8Array, ...holderOf(r as Row) };
  }

  all(): SignedIn[] {
    return this.#db
      .prepare('SELECT * FROM task_page_devices WHERE seen_at > ? ORDER BY person, created_at')
      .all(this.#now() - IDLE_MS)
      .map((r) => ({
        ...{ id: String(r.id), who: holderOf(r as Row).who, name: String(r.name) },
        ...{ signedInAt: Number(r.created_at), seenAt: Number(r.seen_at) },
      }));
  }

  remove(id: string): boolean {
    return !!this.#db.prepare('DELETE FROM task_page_devices WHERE id = ?').run(id).changes;
  }

  /** Signs out all their devices and invalidates unused links too. Returns how many there were. */
  leave(who: Identity): number {
    this.#dropLinks(personOf(who));
    const mine = this.all().filter((d) => personOf(d.who) === personOf(who)).length;
    this.#db.prepare('DELETE FROM task_page_devices WHERE person = ?').run(personOf(who));
    return mine;
  }

  #dropLinks(person: string) {
    for (const r of this.#db.prepare('SELECT * FROM task_page_links').all()) {
      const gone = Number(r.expires_at) <= this.#now() || personOf(holderOf(r as Row).who) === person;
      if (gone) this.#db.prepare('DELETE FROM task_page_links WHERE id = ?').run(r.id as string);
    }
  }
}
