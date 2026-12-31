// Tells all admins in a private message whenever the configuration of a connected system changes (D-57): who changed
// it, what is different and whether it can be undone. Changes to lasting access are written by policy, see changes.ts.
import type { DatabaseSync } from 'node:sqlite';
import type { Card, Identity, PressResult } from '../contracts/index.ts';
import { configOf, createSystems, diffSystem, type SystemChange } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { no, pressedBy, useSystem } from './access-config.ts';

const PREFIX = 'system:';

export class SystemNotices {
  readonly #db: DatabaseSync;
  readonly #systems;
  readonly #history: AccessHistory;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#systems = createSystems(db);
    this.#history = new AccessHistory(db);
  }

  last = (): number => this.#systems.lastChange();

  /**
   * The changes with a number greater than after, one card each. Those clicked on the card of a draft need no notice,
   * as that card already shows the outcome.
   */
  notices(after: number): { card: Card; people: string[] }[] {
    const people = new Grants(this.#db, 'brain').admins();
    return this.#systems
      .changes(after)
      .filter((c) => !c.draft)
      .map((c) => ({ card: this.#card(c), people }));
  }

  #card(c: SystemChange): Card {
    const who = this.#history.nameOf(c.by);
    const did = {
      connect: c.before ? tr`changed the configuration of` : tr`connected`,
      off: tr`disabled`,
      on: tr`enabled`,
      remove: tr`removed`,
    }[c.change];
    const diff = c.change === 'connect' && c.after ? diffSystem(c.before, c.after) : [];
    return {
      id: PREFIX + c.id,
      tone: 'info',
      title: `${who} ${did} ${c.name}`,
      lines: c.change === 'connect' && !diff.length ? [tr`The configuration itself did not change`] : [],
      panels: diff.length ? [{ title: tr`Changes (${diff.length})`, lines: clip(diff) }] : [],
      buttons: diff.length ? [undo(c)] : [],
    };
  }

  /** Returns undefined if it is not such a card. */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    if (!card.startsWith(PREFIX)) return undefined;
    const who = pressedBy(this.#db, by);
    if (typeof who !== 'string') return who;
    const id = Number(card.slice(PREFIX.length));
    const c = this.#systems.changes(id - 1).find((x) => x.id === id);
    const now = c && this.#systems.get(c.name);
    if (!c || button !== 'undo' || !now || JSON.stringify(configOf(now)) !== JSON.stringify(c.after)) {
      return no(tr`Not applied: the configuration of this system has changed again. Handle it in the admin console`);
    }
    if (c.before) useSystem(this.#db, c.before, who, { keepOff: true });
    else this.#systems.setOff(c.name, true, who);
    const text = c.before ? tr`Restored the previous configuration` : tr`Disabled`;
    const lines = [
      c.before
        ? tr`${by.name} restored the previous configuration of ${c.name}, effective immediately`
        : tr`${by.name} disabled ${c.name}, effective immediately`,
    ];
    return { ok: true, text, card: { ...this.#card(c), tone: 'done', lines, buttons: [] } };
  }
}

const undo = (c: SystemChange) =>
  c.before
    ? {
        label: tr`Restore the previous configuration`,
        value: 'undo',
        style: 'danger' as const,
        confirm: tr`${c.name} goes back to the configuration before the change, effective immediately.`,
      }
    : {
        label: tr`Disable`,
        value: 'undo',
        style: 'danger' as const,
        confirm: tr`${c.name} can no longer be accessed as soon as it is disabled.`,
      };

const MAX_LINES = 60;
const clip = (lines: string[]) =>
  lines.length > MAX_LINES
    ? [...lines.slice(0, MAX_LINES), tr`… ${lines.length} in total; see the admin console for all of them`]
    : lines;
