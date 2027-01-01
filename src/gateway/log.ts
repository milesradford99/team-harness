// The egress log: one row in egress_log per decision, with its attribution (session, turn, requester) and the approval
// request id (INV-07).
// Only names of credentials are recorded, never values.
import type { DatabaseSync } from 'node:sqlite';

export interface EgressRecord {
  sessionKey: string;
  turnId: number;
  commander: string;
  method: string;
  host: string;
  path: string;
  verdict: 'allow' | 'deny';
  reason: string;
  /** What was wanted, such as `write gitlab/shop/order-service` or `web`; empty if no resource matched. */
  action: string;
  /** The name of the added credential (not its value); empty if none was added. */
  credential: string;
  /**
   * The approval request opened because write access was missing, or, when allowed, the one the permission came from.
   * Otherwise empty.
   */
  ticket: string;
  /** When allowed, who gave the permission (INV-05); empty if none was needed. */
  grantedBy: string;
}

/** A recorded decision with its time. */
export type PastRequest = EgressRecord & { at: string };

export interface TurnRequests {
  /** The number of requests with a credential. */
  keyed: number;
  denied: number;
}

/** Where it was not recognized what was wanted, what is the host name. */
export interface Denied {
  what: string;
  host: string;
  count: number;
  /** How many people ran into it. */
  people: number;
  last: string;
}

export interface EgressLog {
  record(r: EgressRecord): void;
  /** The latest records, newest first. */
  recent(limit?: number): PastRequest[];
  /** All decisions of a turn, in order. */
  ofTurn(turnId: number): PastRequest[];
  /** How many requests in each of these turns had a credential or were refused. */
  counts(turnIds: number[]): Map<number, TurnRequests>;
  /** How often each connected system was accessed in recent days. */
  used(days: number): Map<string, { count: number; denied: number; last: string }>;
  /** Refusals of recent days grouped by what was accessed, most frequent first. */
  denied(days: number, limit: number): Denied[];
}

export function createEgressLog(db: DatabaseSync): EgressLog {
  migrate(db);
  const insert = db.prepare(
    `INSERT INTO egress_log (session_key, turn_id, commander, method, host, path, verdict, reason, action, credential, ticket, granted_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return {
    record(r) {
      insert.run(
        r.sessionKey,
        r.turnId,
        r.commander,
        r.method,
        r.host,
        r.path,
        r.verdict,
        r.reason,
        r.action,
        r.credential,
        r.ticket,
        r.grantedBy,
      );
    },
    recent: (limit = 100) => select(db, 'ORDER BY id DESC LIMIT ?', limit),
    ofTurn: (turnId) => select(db, 'WHERE turn_id = ? ORDER BY id', turnId),
    counts(turnIds) {
      const rows = db
        .prepare(
          `SELECT turn_id, SUM(credential <> '') AS keyed, SUM(verdict = 'deny') AS denied FROM egress_log
           WHERE turn_id IN (SELECT value FROM json_each(?)) GROUP BY turn_id`,
        )
        .all(JSON.stringify(turnIds)) as Record<string, number>[];
      return new Map(rows.map((r) => [Number(r.turn_id), { keyed: Number(r.keyed), denied: Number(r.denied) }]));
    },
    used(days) {
      // Only entries written `read system/resource` are accesses to a connected system.
      const rows = db
        .prepare(
          `SELECT substr(action, instr(action, ' ') + 1, instr(action, '/') - instr(action, ' ') - 1) AS name,
             count(*) AS n, sum(verdict = 'deny') AS denied, max(at) AS last
           FROM egress_log WHERE at > ? AND (action LIKE 'read %/%' OR action LIKE 'write %/%') GROUP BY name`,
        )
        .all(new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()) as Record<string, string>[];
      return new Map(
        rows.map((r) => [String(r.name), { count: Number(r.n), denied: Number(r.denied), last: String(r.last) }]),
      );
    },
    denied(days, limit) {
      const rows = db
        .prepare(
          `SELECT iif(action IN ('', 'web'), host, action) AS what, max(host) AS host, count(*) AS n,
             count(DISTINCT commander) AS people, max(at) AS last
           FROM egress_log WHERE verdict = 'deny' AND at > ? GROUP BY what ORDER BY n DESC LIMIT ?`,
        )
        .all(new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(), limit) as Record<string, string>[];
      return rows.map((r) => ({
        ...{ what: String(r.what), host: String(r.host), last: String(r.last) },
        ...{ count: Number(r.n), people: Number(r.people) },
      }));
    },
  };
}

function select(db: DatabaseSync, rest: string, param: number): PastRequest[] {
  const rows = db.prepare(`SELECT * FROM egress_log ${rest}`).all(param) as Record<string, string | number | null>[];
  return rows.map((r) => ({
    at: String(r.at),
    sessionKey: String(r.session_key),
    turnId: Number(r.turn_id),
    commander: String(r.commander),
    method: String(r.method),
    host: String(r.host),
    path: String(r.path),
    verdict: r.verdict === 'allow' ? 'allow' : 'deny',
    reason: String(r.reason ?? ''),
    action: String(r.action ?? ''),
    credential: String(r.credential ?? ''),
    ticket: String(r.ticket ?? ''),
    grantedBy: String(r.granted_by ?? ''),
  }));
}

function migrate(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS egress_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    session_key TEXT NOT NULL,
    turn_id INTEGER NOT NULL,
    commander TEXT NOT NULL,
    method TEXT NOT NULL,
    host TEXT NOT NULL,
    path TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reason TEXT NOT NULL
  )`);
  // Columns added later: older databases get them here.
  const cols = new Set((db.prepare('PRAGMA table_info(egress_log)').all() as { name: string }[]).map((c) => c.name));
  if (!cols.has('action')) db.exec(`ALTER TABLE egress_log ADD COLUMN action TEXT NOT NULL DEFAULT ''`);
  if (!cols.has('credential')) db.exec(`ALTER TABLE egress_log ADD COLUMN credential TEXT NOT NULL DEFAULT ''`);
  if (!cols.has('ticket')) db.exec(`ALTER TABLE egress_log ADD COLUMN ticket TEXT NOT NULL DEFAULT ''`);
  if (!cols.has('granted_by')) db.exec(`ALTER TABLE egress_log ADD COLUMN granted_by TEXT NOT NULL DEFAULT ''`);
  // The largest table, as every request adds a row; pages look up the requests of a turn.
  db.exec('CREATE INDEX IF NOT EXISTS egress_log_by_turn ON egress_log (turn_id)');
}
