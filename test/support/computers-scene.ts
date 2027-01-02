// Shared setup for tests of members' computers (D-85, D-134): the rules are the real ones, the computers are only names
// that a test switches on and off.
import { DatabaseSync } from 'node:sqlite';
import { ComputerStore, certify, Permission } from '../../src/computers/index.ts';
import type { ComputerDesk, Identity } from '../../src/contracts/index.ts';

type Checked = Parameters<ComputerDesk['check']>[0];

export function pairedComputers(...owners: Identity[]) {
  const store = new ComputerStore(new DatabaseSync(':memory:'));
  const off = new Set<string>();
  const online = (id: string) => !off.has(id);
  const permission = new Permission(store, online);
  const keyOf = (i: Identity) => `${i.channel}:${i.id}`;
  const ids = owners.map(
    (who) => store.add(who, { name: `${who.name}-mac`, system: 'macOS', cert: certify(who.name).cert }).id,
  );
  /** Every check before a turn, in order. */
  const checks: Checked[] = [];
  const desk = {
    of: (who: Identity) => store.of(keyOf(who)).map((c) => ({ ...c, always: c.alwaysAt > 0, online: online(c.id) })),
    connect: () => '',
    leave: () => '',
    withdraw: (who: Identity) => {
      const [c] = store.of(keyOf(who));
      return c ? `stopped: ${permission.withdraw(c).join(', ')}` : '';
    },
    check(...given: Parameters<ComputerDesk['check']>) {
      checks.push(given[0]);
      return permission.check(...given);
    },
    confirmed: permission.confirmed.bind(permission),
    press(card: string, button: string, by: Identity) {
      const key = /^use:computer:(.+)$/.exec(card)?.[1];
      return key ? permission.press(key, button, by) : undefined;
    },
  };
  return {
    desk,
    checks,
    store,
    permission,
    ids,
    /** Connects or disconnects all of them. */
    connect: (on: boolean) => {
      for (const id of ids) on ? off.delete(id) : off.add(id);
    },
  };
}
