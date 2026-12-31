// Approving, rejecting and resuming from the admin console (D-112). The console and the service are two processes: the
// console records which button of which card was clicked, and the service takes it from there
// and treats it like a click in the chat. So the first click counts, the copies elsewhere show the outcome, and waiting
// tasks continue; what was clicked while the service was not running is caught up at the next start.
import type { DatabaseSync } from 'node:sqlite';
import type { CardFeedback, Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

const EVERY_MS = 300;

export interface LocalClick {
  id: number;
  card: string;
  button: string;
  /** Who clicked, `cli:<system user>`. */
  by: string;
  at: number;
  /** Only there once the service has handled it. */
  done?: { ok: boolean; text: string };
}

export class LocalClicks {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS local_clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, card TEXT NOT NULL UNIQUE, button TEXT NOT NULL,
      by TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER, said TEXT
    )`);
  }

  /**
   * For each card only the latest click is kept: if someone changed their mind before the service handled it, the later
   * one counts.
   */
  put(card: string, button: string, by: string): number {
    const r = this.#db
      .prepare('INSERT OR REPLACE INTO local_clicks (card, button, by, at) VALUES (?, ?, ?, ?)')
      .run(card, button, by, Date.now());
    return Number(r.lastInsertRowid);
  }

  get = (id: number): LocalClick | undefined => this.#select('id = ?', id)[0];
  /** What was last clicked on this card in the console. */
  last = (card: string): LocalClick | undefined => this.#select('card = ?', card)[0];
  waiting = (): LocalClick[] => this.#select('ok IS NULL');

  settle(id: number, { ok, text }: Pick<CardFeedback, 'ok' | 'text'>) {
    this.#db.prepare('UPDATE local_clicks SET ok = ?, said = ? WHERE id = ?').run(Number(ok), text, id);
  }

  #select(where: string, ...params: (string | number)[]): LocalClick[] {
    const rows = this.#db.prepare(`SELECT * FROM local_clicks WHERE ${where} ORDER BY id`).all(...params);
    return rows.map((r) => ({
      ...{ id: Number(r.id), card: String(r.card), button: String(r.button), by: String(r.by), at: Number(r.at) },
      ...(r.ok === null ? {} : { done: { ok: !!r.ok, text: String(r.said) } }),
    }));
  }
}

const whoOf = (by: string): Identity => {
  const id = by.slice('cli:'.length);
  return { channel: 'cli', id, name: tr`${id} (this machine)` };
};

type Press = (click: { card: string; button: string; by: Identity }) => CardFeedback;

/**
 * While an approval request was waiting, the person got lasting access elsewhere: the service noticed by itself, and
 * the one who granted it is named as handling it (policy/clicks.ts).
 */
export const metBy = (press: Press) => (ticket: string) =>
  void press({ card: ticket, button: 'have', by: { channel: 'cli', id: 'brain', name: tr`service` } });

/** The service's side: handles new ones. Returns a function to stop it. */
export function followLocalClicks(db: DatabaseSync, press: Press, log: (msg: string) => void): () => void {
  const clicks = new LocalClicks(db);
  const look = () => {
    for (const { id, card, button, by } of clicks.waiting()) {
      try {
        clicks.settle(id, press({ card, button, by: whoOf(by) }));
      } catch (e) {
        log(tr`Cannot handle the admin console's action on ${card}: ${(e as Error).message}`);
        clicks.settle(id, { ok: false, text: tr`The service failed to handle this. Try again` });
      }
    }
  };
  look();
  const timer = setInterval(() => {
    try {
      look();
    } catch (e) {
      log(tr`Cannot read the admin console's actions: ${(e as Error).message}`);
    }
  }, EVERY_MS);
  return () => clearInterval(timer);
}
