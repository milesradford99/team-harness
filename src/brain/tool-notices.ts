// Tells all admins in a private message whenever a server-side tool changes (D-57, D-79): who enabled, updated or
// disabled what. To undo it, disable it under "External tools" in the admin console.
// Access for groups and people is a change of relations, reported by changes.ts in policy.
import type { DatabaseSync } from 'node:sqlite';
import type { Card, PressResult } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { type ToolChange, ToolStore } from '../tools/index.ts';
import { LEVELS } from './tool-admin.ts';

const DID: Record<ToolChange['what'], string> = {
  enable: tr`enabled the tool`,
  update: tr`updated the tool`,
  off: tr`disabled the tool`,
  on: tr`re-enabled the tool`,
  remove: tr`removed the tool`,
  level: tr`changed who can use the tool`,
  login: tr`signed in to the tool`,
};

export class ToolNotices {
  readonly #db: DatabaseSync;
  readonly #store: ToolStore;
  readonly #history: AccessHistory;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#store = new ToolStore(db);
    this.#history = new AccessHistory(db);
  }

  last = (): number => this.#store.lastChange();

  notices(after: number): { card: Card; people: string[] }[] {
    const people = new Grants(this.#db, 'brain').admins();
    return this.#store.changes(after).map((c) => {
      const now = this.#store.get(c.name);
      const lines = now
        ? [
            now.tool.description,
            tr`Available to: ${LEVELS[now.level]}. To disable it, go to "External tools" in the admin console.`,
          ]
        : [];
      const title = `${this.#history.nameOf(c.by)} ${DID[c.what]} ${c.name}`;
      return { card: { id: `tools:${c.id}`, tone: 'info', title, lines, panels: [], buttons: [] }, people };
    });
  }

  /** These cards have no buttons. */
  press = (): PressResult | undefined => undefined;
}
