// How an approval request asks people: the private card, the notice in the thread and the admin console all say the
// same thing (D-54, D-112).
import type { Ticket, TicketNotice } from '../contracts/index.ts';
import { ticketNotice } from './cards.ts';
import type { Explain } from './explain.ts';
import { identityKey, type Names, type Rules, user } from './rules.ts';

const MAX_ROLES = 3;

/**
 * Those who can decide and share a channel with the requester: people in other channels cannot be messaged privately,
 * and naming them would not help anyone find them.
 */
export const near = (people: string[], channel: string) => people.filter((p) => p.startsWith(`${channel}:`));

export const knownOf = (names: Names, people: string[]) => people.flatMap((p) => names.known(p) ?? []);

export function noticeOf(t: Ticket, o: { rules: Rules; names: Names; explain: Explain }): TicketNotice {
  const { rules, names, explain } = o;
  const groups = rules.rel.find({ subject: user(identityKey(t.commander)), relation: 'member' });
  const roles = groups.filter((e) => e.object.startsWith('role:'));
  const people = near(rules.approvers(t.ref), t.commander.channel);
  return ticketNotice(t, {
    repo: explain.short(t.ref),
    roles: roles.slice(0, MAX_ROLES).map((e) => e.object.slice('role:'.length)),
    people,
    names: knownOf(names, people),
    sensitive: rules.isSensitive(t.ref),
  });
}
