// Which session may use a computer now (D-85, D-134): confirmed by its owner for this task, allowed for good from their
// private chat, or agreed to in a scheduled task. Nobody else can, whichever chat they ask in (INV-18).
import type { ComputerDesk, Identity, PressResult } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { useDecided, useNotice } from './cards.ts';
import { type ComputerStore, keyOf, type Paired } from './store.ts';

export const no = (text: string): PressResult => ({ ok: false, text });
export const GONE = tr`This action is no longer valid`;

export class Permission {
  readonly #store: ComputerStore;
  readonly #online: (id: string) => boolean;
  /** Sessions that use a computer because of the lasting permission, without a confirmation of their own. */
  readonly #relying = new Map<string, string>();
  /** Those that lost it: they cannot start anything there until they are checked again. */
  readonly #stopped = new Set<string>();

  constructor(store: ComputerStore, online: (id: string) => boolean) {
    this.#store = store;
    this.#online = online;
  }

  check: ComputerDesk['check'] = ({ sessionKey, title, from }, id, who) => {
    const c = this.#store.byId(id);
    if (!c) return { ok: false, reason: tr`The computer is no longer paired, so the task cannot go on` };
    if (keyOf(c.owner) !== keyOf(who))
      return { ok: false, reason: tr`The computer "${c.name}" can only be used by ${c.owner.name}` };
    if (!this.#online(id))
      return {
        ...{ ok: false, away: true },
        reason: tr`The computer "${c.name}" is not connected. Open "Team Harness" on that computer and try again`,
      };
    const said = this.#store.use(sessionKey, id);
    const relies = from === 'private' && said !== 'yes' && c.alwaysAt > 0;
    if (relies) this.#relying.set(sessionKey, id);
    else this.#relying.delete(sessionKey);
    if (relies || from === 'agreed' || said === 'yes') {
      this.#stopped.delete(sessionKey);
      return { ok: true };
    }
    if (said === 'no') {
      this.#store.forgetUse(sessionKey);
      return { ok: false, reason: tr`You did not allow this task to use the computer "${c.name}"` };
    }
    this.#store.setUse(sessionKey, id, from === 'private' ? 'offered' : 'asked');
    return {
      ok: false,
      reason: tr`Waiting for the owner of the computer to confirm`,
      notice: useNotice(sessionKey, title, c, from),
    };
  };

  confirmed(sessionKey: string, id: string, who: Identity): boolean {
    const c = this.#store.byId(id);
    return !!c && keyOf(c.owner) === keyOf(who) && this.#online(id) && this.#store.use(sessionKey, id) === 'yes';
  }

  /** Withdraws the lasting permission. Returns the sessions that relied on it, for what they run to be stopped. */
  withdraw({ id }: Pick<Paired, 'id'>): string[] {
    this.#store.setAlways(id, false);
    const lost = [...this.#relying].filter(([, computer]) => computer === id).map(([sessionKey]) => sessionKey);
    for (const sessionKey of lost) {
      this.#relying.delete(sessionKey);
      this.#stopped.add(sessionKey);
    }
    return lost;
  }

  /** Why this session may not start anything now: a direct agent goes on without the computer and would try again. */
  refusal = (sessionKey: string): string | undefined =>
    this.#stopped.has(sessionKey) ? tr`The owner withdrew the permission to use this computer` : undefined;

  /** The owner clicked the card. */
  press(sessionKey: string, button: string, by: Identity): PressResult {
    if (!['yes', 'no', 'always'].includes(button)) return no(tr`There is no such action`);
    const asked = this.#store.asked(sessionKey);
    const always = button === 'always';
    // Only the card of a task from the private chat offers the lasting permission.
    if (!asked || (always && !asked.offered)) return no(GONE);
    const { computer: c } = asked;
    if (keyOf(c.owner) !== keyOf(by)) return no(tr`Nothing changed: only ${c.owner.name} can confirm`);
    const yes = button !== 'no';
    if (always) {
      this.#store.setAlways(c.id, true);
      this.#store.forgetUse(sessionKey);
    } else this.#store.setUse(sessionKey, c.id, yes ? 'yes' : 'no');
    const card = useDecided(sessionKey, c, yes, always);
    return { ok: true, text: yes ? tr`The task may use it now` : tr`Rejected`, card, opened: `computer:${sessionKey}` };
  }
}
