// Private cards to the people who can handle something (D-61): records where they went, and once someone handled it,
// replaces everyone's copy with the outcome.
import type { DatabaseSync } from 'node:sqlite';
import type { Card, ChannelAdapter } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { addColumns } from './schema.ts';

/** A card still waiting for someone. */
export interface OpenCard {
  card: Card;
  sentAt: number;
}

export class PrivateCards {
  readonly #db: DatabaseSync;
  readonly #channel: ChannelAdapter;
  readonly #log: (msg: string) => void;

  constructor(o: { db: DatabaseSync; channel: ChannelAdapter; log: (msg: string) => void }) {
    this.#db = o.db;
    this.#channel = o.channel;
    this.#log = o.log;
    this.#db.exec(`CREATE TABLE IF NOT EXISTS private_cards (
      card TEXT NOT NULL,
      person TEXT NOT NULL,
      ref TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      PRIMARY KEY (card, person)
    )`);
    // The content of the card, shown on the task page (D-96); missing for those sent earlier.
    addColumns(o.db, 'private_cards', { card_json: 'TEXT' });
  }

  /** Someone was asked about this since then, and there is no outcome yet. */
  askedSince(card: string, since: number): boolean {
    return !!this.#db.prepare('SELECT 1 FROM private_cards WHERE card = ? AND sent_at >= ? LIMIT 1').get(card, since);
  }

  /** Cards sent to this person without an outcome; only those that need them to act, not notices. */
  of(person: string): OpenCard[] {
    const rows = this.#db
      .prepare('SELECT card_json, sent_at FROM private_cards WHERE person = ? AND card_json IS NOT NULL')
      .all(person);
    return rows
      .map((r) => ({ card: JSON.parse(String(r.card_json)) as Card, sentAt: Number(r.sent_at) }))
      .filter(({ card }) => card.tone === 'waiting' && card.buttons.length > 0);
  }

  /** Returns whether at least one person got it. */
  async send(card: Card, people: string[]): Promise<boolean> {
    const sent = await Promise.all(
      people.map(async (person) => {
        try {
          const ref = await this.#channel.show({ person }, card);
          this.#db
            .prepare(
              'INSERT OR REPLACE INTO private_cards (card, person, ref, sent_at, card_json) VALUES (?, ?, ?, ?, ?)',
            )
            .run(card.id, person, ref, Date.now(), JSON.stringify(card));
          return true;
        } catch (e) {
          this.#log(tr`Cannot send a private message to ${person}: ${(e as Error).message}`);
          return false;
        }
      }),
    );
    return sent.includes(true);
  }

  /**
   * Still waiting for someone, only the content changed: update the card that is there instead of disturbing people
   * with another.
   */
  async refresh(card: Card) {
    const json = JSON.stringify(card);
    const rows = this.#db
      .prepare('UPDATE private_cards SET card_json = ? WHERE card = ? RETURNING person, ref')
      .all(json, card.id);
    await this.#show(card, rows);
  }

  /** There is an outcome: replace everyone's copy. */
  async replace(card: Card) {
    const rows = this.#db.prepare('DELETE FROM private_cards WHERE card = ? RETURNING person, ref').all(card.id);
    await this.#show(card, rows);
  }

  async #show(card: Card, rows: Record<string, unknown>[]) {
    await Promise.all(
      rows.map(({ person, ref }) =>
        this.#channel
          .show({ person: String(person) }, card, String(ref))
          .catch((e: Error) => this.#log(tr`Cannot update the private card sent to ${String(person)}: ${e.message}`)),
      ),
    );
  }
}
