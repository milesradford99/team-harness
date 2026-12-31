// Reads the records of approval requests and permission changes for the web pages on the service's machine: read-only,
// never changes a request.
import type { DatabaseSync } from 'node:sqlite';
import type { Card, Identity, IdentityKey } from '../contracts/index.ts';
import { useNotice } from './cards.ts';
import { Explain } from './explain.ts';
import { noticeOf } from './notice.ts';
import { type Edge, type Relation, Relations } from './relations.ts';
import { Names, Rules } from './rules.ts';
import { TICKET_MS, Tickets, ticketOf } from './tickets.ts';

export interface PastTicket {
  id: string;
  turnId: number;
  commander: Identity;
  resource: string;
  request: string;
  status: string;
  createdAt: number;
  /** A Choice from tickets.ts, or reject; missing if not decided yet. */
  choice: string | undefined;
  decidedBy: Identity | undefined;
}

export interface AccessChange {
  at: number;
  change: 'add' | 'remove';
  subject: string;
  relation: Relation;
  object: string;
  by: string;
  ticket: string | undefined;
  expiresAt: number | undefined;
}

type Row = Record<string, string | number | null>;
const text = (v: string | number | null | undefined) => (v === null || v === undefined ? undefined : String(v));

export class AccessHistory {
  readonly #db: DatabaseSync;
  readonly #names: Names;
  readonly #relations: Relations;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#names = new Names(db);
    this.#relations = new Relations(db);
    // A data directory from a fresh install, where the service has never run, does not have this table.
    new Tickets(db, Date.now);
  }

  /** The name of a person or group given as `channel:id`; returned unchanged if never seen. */
  nameOf = (key: string): string => this.#names.of(key);

  /** Remembers the name of a person or group. */
  remember = (key: string, name: string) => this.#names.remember(key, name);

  /** People and groups seen so far: `channel:id` and name. */
  known(): { key: string; name: string }[] {
    const rows = this.#db.prepare('SELECT key FROM names ORDER BY name').all() as { key: string }[];
    return rows.flatMap(({ key }) => {
      const name = this.#names.known(key);
      return name ? [{ key, name }] : [];
    });
  }

  /**
   * Long-term permissions in effect now, and registered resources; permissions valid for a single turn are left out.
   */
  current = (): Edge[] =>
    this.#relations
      .find({})
      .filter((e) => ![e.subject, e.object].some((x) => x.startsWith('turn:')) && !e.subject.startsWith('set:'));

  /** Still waiting for approval; expired ones do not count. */
  waiting(): PastTicket[] {
    return this.#tickets(`status = 'waiting' AND created_at > ?`, Date.now() - TICKET_MS);
  }

  /** The card sent privately to approvers: its full content and the available buttons (D-112). */
  card(id: string): Card | undefined {
    const r = this.#db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
    const rules = new Rules(this.#relations);
    return r && noticeOf(ticketOf(r), { rules, names: this.#names, explain: new Explain(rules, this.#names) }).card;
  }

  /** The card asking an admin to authorize this person to use a direct-mode bot. */
  useCard = (who: IdentityKey): Card => useNotice(this.nameOf(who), who, [], []).card;

  ofTurn = (turnId: number): PastTicket[] => this.#tickets('turn_id = ?', turnId);

  /** All requests, newest first. */
  tickets = (): PastTicket[] => this.#tickets('created_at > ?', 0).reverse();

  ticket = (id: string): PastTicket | undefined => this.#tickets('id = ?', id)[0];

  #tickets(where: string, param: string | number): PastTicket[] {
    const rows = this.#db.prepare(`SELECT * FROM tickets WHERE ${where} ORDER BY rowid`).all(param) as Row[];
    return rows.map((r) => ({
      id: String(r.id),
      turnId: Number(r.turn_id),
      commander: JSON.parse(String(r.commander_json)) as Identity,
      resource: String(r.resource),
      request: String(r.request),
      status: String(r.status),
      createdAt: Number(r.created_at),
      choice: text(r.choice),
      decidedBy: r.decided_by ? (JSON.parse(String(r.decided_by)) as Identity) : undefined,
    }));
  }

  /**
   * Changes to long-term permissions, newest first. Permissions valid for a single turn are left out, as they belong to
   * that turn's approval request; so is the built-in fact that "business" is part of "all".
   */
  changes(limit = 200): AccessChange[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM relation_log WHERE subject NOT LIKE 'turn:%' AND subject NOT LIKE 'set:%' ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as Row[];
    return rows.map((r) => ({
      at: Number(r.at),
      change: r.change === 'add' ? 'add' : 'remove',
      subject: String(r.subject),
      relation: r.relation as Relation,
      object: String(r.object),
      by: String(r.by),
      ticket: text(r.ticket),
      expiresAt: r.expires_at === null ? undefined : Number(r.expires_at),
    }));
  }
}
