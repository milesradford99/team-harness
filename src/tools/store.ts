// Enabled tools and the records of calls, in the service's database (D-79).
// What is stored is the full text an admin confirmed: if the repository changes later, this does not, until they
// confirm again (INV-12).
import type { DatabaseSync } from 'node:sqlite';
import type { TextFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { parseTool, type Tool } from './manifest.ts';

/** Who can use it: all enabled groups; only chosen groups; sensitive. policy decides what that means. */
export type Level = 'all' | 'named' | 'sensitive';

export interface Enabled {
  tool: Tool;
  level: Level;
  off: boolean;
  by: string;
  at: string;
}

/** A change to a tool: enabled, updated, disabled, enabled again, removed, or opened to others. */
export interface ToolChange {
  id: number;
  name: string;
  what: 'enable' | 'update' | 'off' | 'on' | 'remove' | 'level' | 'login';
  by: string;
  at: string;
}

export interface CallRecord {
  sessionKey: string;
  turnId: number;
  commander: string;
  tool: string;
  action: string;
  resource: string;
  access: 'read' | 'write';
  /** The arguments, cut off if too long. */
  params: Record<string, string>;
  /** ok: succeeded; failed: ran without success; denied: no permission or limited, did not run. */
  outcome: 'ok' | 'failed' | 'denied';
  reason: string;
  ms: number;
  /** How large the result was. */
  bytes: number;
  /** Names of the credentials used, not their values. */
  keys: string;
  grantedBy: string;
  ticket: string;
}
export type PastCall = CallRecord & { id: number; at: string };

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
type Row = Record<string, string | number | null>;

export class ToolStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS tools (
        name TEXT PRIMARY KEY, files_json TEXT NOT NULL, level TEXT NOT NULL, off INTEGER NOT NULL DEFAULT 0,
        by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE TABLE IF NOT EXISTS tool_changes (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, what TEXT NOT NULL, by TEXT NOT NULL,
        at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE TABLE IF NOT EXISTS tool_calls (
        id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (${NOW}), session_key TEXT NOT NULL, turn_id INTEGER NOT NULL,
        commander TEXT NOT NULL, tool TEXT NOT NULL, action TEXT NOT NULL, resource TEXT NOT NULL, access TEXT NOT NULL,
        params_json TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL, ms INTEGER NOT NULL, bytes INTEGER NOT NULL,
        keys TEXT NOT NULL, granted_by TEXT NOT NULL, ticket TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tool_calls_by_turn ON tool_calls (turn_id);
      CREATE TABLE IF NOT EXISTS site_pauses (site TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (${NOW}));
      CREATE TABLE IF NOT EXISTS tool_guides (
        session_key TEXT PRIMARY KEY, text TEXT NOT NULL, at TEXT NOT NULL DEFAULT (${NOW})
      );
    `);
  }

  list = (): Enabled[] =>
    (this.#db.prepare('SELECT * FROM tools ORDER BY name').all() as Row[]).flatMap((r) => {
      const [name, files] = [String(r.name), JSON.parse(String(r.files_json)) as TextFile[]];
      // It was checked when stored. If it cannot be read, its built-in tool must have been dropped in an update; it is
      // then ignored without affecting others.
      try {
        return [
          { tool: parseTool(name, files), level: r.level as Level, off: !!r.off, by: String(r.by), at: String(r.at) },
        ];
      } catch (e) {
        console.error(tr`The tool ${name} cannot be used: ${(e as Error).message}`);
        return [];
      }
    });

  get = (name: string): Enabled | undefined => this.list().find((e) => e.tool.name === name);

  /**
   * Enables it, or replaces it with a new version. A disabled tool stays disabled after an update; who can use it does
   * not change unless given.
   */
  save(t: Tool, by: string, level?: Level) {
    const had = this.#db.prepare('SELECT 1 FROM tools WHERE name = ?').get(t.name);
    this.#db
      .prepare(
        `INSERT INTO tools (name, files_json, by, level) VALUES (?1, ?2, ?3, coalesce(?4, 'named'))
         ON CONFLICT DO UPDATE SET files_json = excluded.files_json, by = excluded.by, at = ${NOW}, level = coalesce(?4, level)`,
      )
      .run(t.name, JSON.stringify(t.files), by, level ?? null);
    this.#changed(t.name, had ? 'update' : 'enable', by);
  }

  /** Disables or enables; returns whether there is such a tool. */
  turn(name: string, off: boolean, by: string): boolean {
    const r = this.#db.prepare('UPDATE tools SET off = ? WHERE name = ? AND off <> ?').run(+off, name, +off);
    if (r.changes) this.#changed(name, off ? 'off' : 'on', by);
    return !!this.#db.prepare('SELECT 1 FROM tools WHERE name = ?').get(name);
  }

  setLevel(name: string, level: Level, by: string) {
    const r = this.#db.prepare('UPDATE tools SET level = ? WHERE name = ? AND level <> ?').run(level, name, level);
    if (r.changes) this.#changed(name, 'level', by);
  }

  remove(name: string, by: string): boolean {
    const r = this.#db.prepare('DELETE FROM tools WHERE name = ?').run(name);
    if (r.changes) this.#changed(name, 'remove', by);
    return r.changes > 0;
  }

  /** An admin completed signing in or switched accounts. */
  signedIn = (name: string, by: string) => this.#changed(name, 'login', by);

  #changed(name: string, what: ToolChange['what'], by: string) {
    this.#db.prepare('INSERT INTO tool_changes (name, what, by) VALUES (?, ?, ?)').run(name, what, by);
  }

  lastChange = () => Number(this.#db.prepare('SELECT max(id) AS id FROM tool_changes').get()?.id ?? 0);

  changes = (after: number) =>
    this.#db.prepare('SELECT * FROM tool_changes WHERE id > ? ORDER BY id').all(after) as unknown as ToolChange[];

  // ---- Records of calls ----

  record(c: CallRecord) {
    this.#db
      .prepare(
        `INSERT INTO tool_calls (session_key, turn_id, commander, tool, action, resource, access, params_json, outcome,
           reason, ms, bytes, keys, granted_by, ticket) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ...[c.sessionKey, c.turnId, c.commander, c.tool, c.action, c.resource, c.access, JSON.stringify(c.params)],
        ...[c.outcome, c.reason, c.ms, c.bytes, c.keys, c.grantedBy, c.ticket],
      );
  }

  /** Newest first. */
  calls = (o: { tool?: string; limit?: number } = {}): PastCall[] =>
    this.#calls('WHERE (?1 IS NULL OR tool = ?1) ORDER BY id DESC LIMIT ?2', o.tool ?? null, o.limit ?? 100);

  /** Calls since a moment that did not work, and those refused for good: an open request is waiting for an approval. */
  troubles = (since: number): PastCall[] =>
    this.#calls(
      `WHERE at > ? AND (outcome = 'failed' OR (outcome = 'denied' AND ticket = '')) ORDER BY id`,
      new Date(since).toISOString(),
    );

  callsOfTurn = (turnId: number): PastCall[] => this.#calls('WHERE turn_id = ? ORDER BY id', turnId);

  #calls(rest: string, ...params: (string | number | null)[]): PastCall[] {
    return (this.#db.prepare(`SELECT * FROM tool_calls ${rest}`).all(...params) as Row[]).map((r) => ({
      ...{ id: Number(r.id), at: String(r.at), sessionKey: String(r.session_key), turnId: Number(r.turn_id) },
      ...{ commander: String(r.commander), tool: String(r.tool), action: String(r.action) },
      ...{ resource: String(r.resource), access: r.access as CallRecord['access'] },
      params: JSON.parse(String(r.params_json)) as Record<string, string>,
      ...{ outcome: r.outcome as CallRecord['outcome'], reason: String(r.reason), ms: Number(r.ms) },
      ...{ bytes: Number(r.bytes), keys: String(r.keys), grantedBy: String(r.granted_by), ticket: String(r.ticket) },
    }));
  }

  // ---- Websites used with a login (D-93) ----

  /**
   * How often a website was really opened since some time, oldest first; counted together when several tools open the
   * same website, since they use the same account.
   */
  visits = (site: string, since: string) =>
    (
      this.#db
        .prepare(
          `SELECT at, access, action, outcome FROM tool_calls
           WHERE at > ?1 AND outcome <> 'denied' AND resource LIKE 'tools/%' AND substr(resource, -length(?2) - 1) = '/' || ?2
           ORDER BY id`,
        )
        .all(since, site) as Row[]
    ).map((r) => ({
      ...{ at: Date.parse(String(r.at)), access: r.access as CallRecord['access'] },
      ...{ action: String(r.action), ok: r.outcome === 'ok' },
    }));

  /** The website asked for verification: nobody touches it again until an admin has dealt with it. */
  pause = (site: string) => void this.#db.prepare('INSERT OR IGNORE INTO site_pauses (site) VALUES (?)').run(site);
  resume = (site: string) => void this.#db.prepare('DELETE FROM site_pauses WHERE site = ?').run(site);
  paused = (site: string) => !!this.#db.prepare('SELECT 1 FROM site_pauses WHERE site = ?').get(site);

  // ---- The catalog of each session ----

  /**
   * Whatever was given first stays: changing the system prompt voids everything cached before. An empty string means
   * nothing was available then.
   */
  guide(sessionKey: string, make: () => string): string {
    const row = this.#db.prepare('SELECT text FROM tool_guides WHERE session_key = ?').get(sessionKey);
    if (row) return String(row.text);
    const text = make();
    this.#db.prepare(`DELETE FROM tool_guides WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-180 days')`).run();
    this.#db.prepare('INSERT INTO tool_guides (session_key, text) VALUES (?, ?)').run(sessionKey, text);
    return text;
  }
}
