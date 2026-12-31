// The relation table (D-55): who has which relation to which object. All permissions are derived from the records here;
// there is no other place.
// Objects are written `type:name`: user:feishu:on_x, role:dev, group:feishu:oc_x, turn:12,
// res:gitlab/shop/order-service, set:business.
// Every change also adds a line to relation_log, which is never deleted and answers "who changed this, when, and
// because of which request".
import type { DatabaseSync } from 'node:sqlite';

/**
 * - in: resource → resource set, resource set → resource set
 * - member: person → role
 * - reader: group → resource or resource set
 * - writer: person, role, scheduled task or turn → resource or resource set
 * - owner: person or role → resource or resource set; whoever owns "all" is an admin
 * - uses: group → a bot other than the first that is enabled in this group (D-88)
 * - lends: scheduled task → one of its runs, so that write access granted to the task works in that turn (D-103)
 * - hosts: group → turn; commands: person → turn (written when the service starts a turn, deleted when it ends)
 */
export type Relation = 'in' | 'member' | 'reader' | 'writer' | 'owner' | 'uses' | 'hosts' | 'commands' | 'lends';

export interface Triple {
  subject: string;
  relation: Relation;
  object: string;
}

export interface Provenance {
  /**
   * Who added it: `channel:id`, `cli:<system user>` for commands on the machine, and `brain` for the service itself.
   */
  by: string;
  ticket?: string;
  /** Valid until this time (ms); expired records do not count. */
  expiresAt?: number;
}

export interface Edge extends Triple, Provenance {
  id: number;
  /** When it was added (ms). */
  at: number;
}

/** One row of relation_log. */
export interface LoggedChange extends Edge {
  change: 'add' | 'remove';
}

/**
 * A resource plus the resource sets it is in; a person plus the roles they are in. UNION removes duplicates, so sets
 * that contain each other do not loop forever.
 */
const LIVE = '(r.expires_at IS NULL OR r.expires_at > :now)';
const UP = `WITH RECURSIVE
  objs(id) AS (SELECT value FROM json_each(:objects)
    UNION SELECT r.object FROM relations r JOIN objs ON r.subject = objs.id AND r.relation = 'in' AND ${LIVE}),
  who(id) AS (SELECT :subject
    UNION SELECT r.object FROM relations r JOIN who ON r.subject = who.id AND r.relation = 'member' AND ${LIVE})`;

type Row = Record<string, string | number | null>;

export class Relations {
  readonly #db: DatabaseSync;
  readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS relations (
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL, relation TEXT NOT NULL, object TEXT NOT NULL,
        by TEXT NOT NULL, ticket TEXT, at INTEGER NOT NULL, expires_at INTEGER,
        UNIQUE (subject, relation, object)
      );
      CREATE INDEX IF NOT EXISTS relations_by_object ON relations (object, relation);
      CREATE TABLE IF NOT EXISTS relation_log (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, change TEXT NOT NULL,
        subject TEXT NOT NULL, relation TEXT NOT NULL, object TEXT NOT NULL,
        by TEXT NOT NULL, ticket TEXT, expires_at INTEGER
      );
      -- People used to be recorded by per-app ids (ou_). Now that union_id (on_) is used, those match nobody and would
      -- only show up as admins who do not exist (D-88).
      DELETE FROM relations WHERE subject LIKE 'user:feishu:ou\\_%' ESCAPE '\\';
    `);
  }

  /** Adds a record; if it exists, replaces its origin and expiry (approving again extends it). */
  add(t: Triple, p: Provenance) {
    // Uses the same time as the record: undoing a change relies on it to tell whether the current record is the one
    // added then.
    const at = this.now();
    const values = [t.subject, t.relation, t.object, p.by, p.ticket ?? null, at, p.expiresAt ?? null];
    this.#db
      .prepare(
        `INSERT INTO relations (subject, relation, object, by, ticket, at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET by = excluded.by, ticket = excluded.ticket, at = excluded.at, expires_at = excluded.expires_at`,
      )
      .run(...values);
    this.#log('add', t, p, at);
  }

  /** Deletes a record and returns whether it existed. */
  remove(t: Triple, by: string): boolean {
    const r = this.#db
      .prepare('DELETE FROM relations WHERE subject = ? AND relation = ? AND object = ?')
      .run(t.subject, t.relation, t.object);
    if (r.changes) this.#log('remove', t, { by });
    return r.changes > 0;
  }

  /** The group, requester and scheduled task of each turn are not logged: the session's turn table already has them. */
  #log(change: 'add' | 'remove', t: Triple, p: Provenance, at = this.now()) {
    if (['hosts', 'commands', 'lends'].includes(t.relation)) return;
    this.#db
      .prepare(
        `INSERT INTO relation_log (at, change, subject, relation, object, by, ticket, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(at, change, t.subject, t.relation, t.object, p.by, p.ticket ?? null, p.expiresAt ?? null);
  }

  /** Changes numbered above after, oldest first. */
  changes(after: number): LoggedChange[] {
    const rows = this.#db.prepare('SELECT * FROM relation_log WHERE id > ? ORDER BY id').all(after) as Row[];
    return rows.map((r) => ({ ...toEdge(r), change: r.change === 'add' ? 'add' : 'remove' }));
  }

  lastChange = (): number => Number(this.#db.prepare('SELECT max(id) AS id FROM relation_log').get()?.id ?? 0);

  /**
   * Whether subject (or a role it is in) has one of these relations to any of objects (or to a resource set they are
   * in).
   */
  has = (subject: string, relations: Relation[], objects: string[]) =>
    this.because(subject, relations, objects) !== undefined;

  /** Same as above, but returns the record; the earliest one if there are several. */
  because(subject: string, relations: Relation[], objects: string[]): Edge | undefined {
    const row = this.#db
      .prepare(
        `${UP} SELECT r.* FROM relations r WHERE r.subject IN (SELECT id FROM who) AND r.object IN (SELECT id FROM objs)
         AND r.relation IN (SELECT value FROM json_each(:relations)) AND ${LIVE} ORDER BY r.id LIMIT 1`,
      )
      .get({
        subject,
        objects: JSON.stringify(objects),
        relations: JSON.stringify(relations),
        now: this.now(),
      }) as Row | undefined;
    return row && toEdge(row);
  }

  /** Records with these relations to objects (or to resource sets they are in), direct ones first. */
  on(relations: Relation[], objects: string[]): Edge[] {
    const rows = this.#db
      .prepare(
        `${UP} SELECT r.* FROM relations r WHERE r.object IN (SELECT id FROM objs)
         AND r.relation IN (SELECT value FROM json_each(:relations)) AND ${LIVE}
         ORDER BY r.object IN (SELECT value FROM json_each(:objects)) DESC, r.id`,
      )
      .all({
        subject: '',
        objects: JSON.stringify(objects),
        relations: JSON.stringify(relations),
        now: this.now(),
      }) as Row[];
    return rows.map(toEdge);
  }

  /** Finds records by the given fields, without following sets upwards. */
  find(t: Partial<Triple>): Edge[] {
    const rows = this.#db
      .prepare(
        `SELECT r.* FROM relations r WHERE (:subject IS NULL OR r.subject = :subject)
         AND (:relation IS NULL OR r.relation = :relation) AND (:object IS NULL OR r.object = :object)
         AND ${LIVE} ORDER BY r.id`,
      )
      .all({
        subject: t.subject ?? null,
        relation: t.relation ?? null,
        object: t.object ?? null,
        now: this.now(),
      }) as Row[];
    return rows.map(toEdge);
  }

  byId(id: number): Edge | undefined {
    const r = this.#db.prepare('SELECT * FROM relations WHERE id = ?').get(id) as Row | undefined;
    return r && toEdge(r);
  }

  /** Members of a role, including those of nested roles. */
  members(role: string): string[] {
    const rows = this.#db
      .prepare(
        `WITH RECURSIVE below(id) AS (SELECT :role
           UNION SELECT r.subject FROM relations r JOIN below ON r.object = below.id AND r.relation = 'member' AND ${LIVE})
         SELECT id FROM below WHERE id LIKE 'user:%' ORDER BY id`,
      )
      .all({ role, now: this.now() }) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** All or nothing. */
  transaction(f: () => void) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      f();
      this.#db.exec('COMMIT');
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
  }
}

function toEdge(r: Row): Edge {
  return {
    id: Number(r.id),
    subject: String(r.subject),
    relation: r.relation as Relation,
    object: String(r.object),
    by: String(r.by),
    at: Number(r.at),
    ...(r.ticket === null ? {} : { ticket: String(r.ticket) }),
    ...(r.expires_at === null ? {} : { expiresAt: Number(r.expires_at) }),
  };
}
