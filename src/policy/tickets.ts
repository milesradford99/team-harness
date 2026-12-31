// Approval requests (D-54, INV-08): ids, states, decided once, used once, void after 7 days. Stored in SQLite, so they
// can still be approved after the service restarts.
// Who can approve and what an approval grants is in desk.ts; this file only handles the requests themselves.
import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ActionCall, Identity, JobRef, ResourceRef, Ticket, TicketStatus } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { identityKey, resourceText } from './rules.ts';

/**
 * What was approved: only this time, long-term for the scheduled task that asked, long-term for the requester, or a
 * role; have means a long-term permission was granted elsewhere, so approval is no longer needed.
 */
export type Choice = 'once' | 'job' | 'person' | 'have' | `role:${string}`;

export type NewTicket = Pick<Ticket, 'sessionKey' | 'turnId' | 'commander' | 'ref' | 'request' | 'action' | 'job'>;

/** Characters used in request ids, without the easily confused 0, O, 1 and I. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/**
 * An approval covers a single turn, so approving a few days late gives nothing extra. If this were too short, a request
 * made on Friday would have to be made again on Monday.
 */
export const TICKET_DAYS = 7;
export const TICKET_MS = TICKET_DAYS * 24 * 3600_000;
const DIGEST = `coalesce(json_extract(action_json, '$.digest'), '')`;

export const STATUS_TEXT: Record<TicketStatus, string> = {
  waiting: tr`Waiting for approval`,
  approved: tr`Approved`,
  used: tr`Approved and used`,
  rejected: tr`Rejected`,
  expired: tr`Expired after ${TICKET_DAYS} days without a decision`,
};

type Row = Record<string, unknown>;

/** One row of the table is one request. */
export const ticketOf = (r: Row): Ticket => ({
  id: String(r.id),
  kind: 'permission' as const,
  sessionKey: String(r.session_key),
  turnId: Number(r.turn_id),
  commander: JSON.parse(String(r.commander_json)) as Identity,
  ref: JSON.parse(String(r.ref_json)) as ResourceRef,
  request: String(r.request),
  ...(r.action_json ? { action: JSON.parse(String(r.action_json)) as ActionCall } : {}),
  ...(r.job_json ? { job: JSON.parse(String(r.job_json)) as JobRef } : {}),
  status: r.status as TicketStatus,
  createdAt: new Date(Number(r.created_at)).toISOString(),
  ...(r.decided_by ? { decidedBy: JSON.parse(String(r.decided_by)) as Identity } : {}),
});

export class Tickets {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.#db = db;
    this.#now = now;
    db.exec(`CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, session_key TEXT NOT NULL, turn_id INTEGER NOT NULL,
      commander_key TEXT NOT NULL, commander_json TEXT NOT NULL, resource TEXT NOT NULL, ref_json TEXT NOT NULL,
      request TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      choice TEXT, decided_by TEXT, decided_at INTEGER, told INTEGER NOT NULL DEFAULT 0
    )`);
    // Only add columns, never change the table (D-76), so that older versions can still open the same database.
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('tickets');
    for (const name of ['action_json', 'job_json']) {
      if (!columns.some((c) => c.name === name)) db.exec(`ALTER TABLE tickets ADD COLUMN ${name} TEXT`);
    }
  }

  open(t: NewTicket): Ticket {
    let id: string;
    do id = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    while (this.get(id));
    this.#db
      .prepare(
        `INSERT INTO tickets (id, kind, session_key, turn_id, commander_key, commander_json, resource, ref_json, request, status, created_at, action_json, job_json)
         VALUES (?, 'permission', ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`,
      )
      .run(
        id,
        t.sessionKey,
        t.turnId,
        identityKey(t.commander),
        JSON.stringify(t.commander),
        resourceText(t.ref),
        JSON.stringify(t.ref),
        t.request,
        this.#now(),
        t.action ? JSON.stringify(t.action) : null,
        t.job ? JSON.stringify(t.job) : null,
      );
    return this.get(id) as Ticket;
  }

  get(id: string): Ticket | undefined {
    return this.#select('id = ?', id.toUpperCase())[0];
  }

  /**
   * A request this person opened for this resource in this thread that still counts, or one rejected in this very turn:
   * neither needs a new request.
   * For operations with explicit parameters, only the same parameters count as the same thing.
   */
  standing(t: NewTicket): Ticket | undefined {
    return this.#select(
      `session_key = ? AND commander_key = ? AND resource = ? AND ${DIGEST} = ? AND (status IN ('waiting', 'approved') OR (status = 'rejected' AND turn_id = ?))`,
      t.sessionKey,
      identityKey(t.commander),
      resourceText(t.ref),
      t.action?.digest ?? '',
      t.turnId,
    ).at(-1);
  }

  waiting = (): Ticket[] => this.#select(`status = 'waiting'`);

  /** How many operations in this session are still waiting for approval. */
  waitingActions = (sessionKey: string): number =>
    this.#select(`session_key = ? AND status = 'waiting' AND action_json IS NOT NULL`, sessionKey).length;

  /** Only requests that are still waiting can be decided (INV-08: decided once). */
  decide(id: string, by: Identity, choice: Choice | 'reject') {
    this.#db
      .prepare(
        `UPDATE tickets SET status = ?, choice = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'waiting'`,
      )
      .run(choice === 'reject' ? 'rejected' : 'approved', choice, JSON.stringify(by), this.#now(), id);
  }

  /**
   * The turn that starts automatically picks up requests approved for this person. Once picked up they cannot be used
   * again (INV-08: used once).
   */
  claim(sessionKey: string, commander: Identity): { ticket: Ticket; once: boolean }[] {
    const mine = `session_key = ? AND commander_key = ? AND status = 'approved'`;
    const tickets = this.#select(mine, sessionKey, identityKey(commander));
    return tickets.map((ticket) => {
      const r = this.#db.prepare(`UPDATE tickets SET status = 'used' WHERE id = ? RETURNING choice`).get(ticket.id);
      return { ticket: { ...ticket, status: 'used' as const }, once: r?.choice === 'once' };
    });
  }

  rejections(sessionKey: string): Ticket[] {
    const r = this.#select(`session_key = ? AND status = 'rejected' AND told = 0`, sessionKey);
    this.#db.prepare(`UPDATE tickets SET told = 1 WHERE session_key = ? AND status = 'rejected'`).run(sessionKey);
    return r;
  }

  #select(where: string, ...params: (string | number)[]): Ticket[] {
    this.#db
      .prepare(`UPDATE tickets SET status = 'expired' WHERE status IN ('waiting', 'approved') AND created_at < ?`)
      .run(this.#now() - TICKET_MS);
    const rows = this.#db.prepare(`SELECT * FROM tickets WHERE ${where} ORDER BY rowid`).all(...params);
    return rows.map(ticketOf);
  }
}
