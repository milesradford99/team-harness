// Wording for approvals and for enabling groups (D-61): the thread only says who is being waited for, and those who can
// decide click the card in their private chat. Only facts the service itself knows are written, never text from the
// model.
import type { Card, CardButton, IdentityKey, SpaceInfo, Ticket, TicketNotice } from '../contracts/index.ts';
import { language, sentences, tr } from '../lang/index.ts';
import { paramLines } from './actions.ts';
import { resourceText } from './rules.ts';
import { TICKET_DAYS } from './tickets.ts';

/** How long a long-term grant to a person lasts. */
export const PERSON_DAYS = 90;

/**
 * What an approval really gives: access to the repository, not just the request at hand. Both the approver and the
 * readers need to know that (D-54).
 */
const SCOPE = tr`Approval lets this task, and only this task, write to the repository. The permission is withdrawn when the task ends.`;
/** Operations with explicit parameters: the approval covers exactly the parameters on the card (D-79). */
const ONCE = tr`Approval allows one run with exactly these parameters. Any change to them needs a new request.`;
const EXPIRES = tr`Canceled automatically if not handled within ${TICKET_DAYS} days.`;

/** "Zhang", "Zhang or Li", "Zhang and 3 others"; if no names are known, their role. */
export function anyOf(names: string[], unknown = tr`an owner or an admin`): string {
  if (!names.length) return unknown;
  const s = names.length > 2 ? tr`${names[0]} and others (${names.length} in total)` : names.join(tr` or `);
  if (language !== 'zh') return s;
  return `${/^\w/.test(s) ? ' ' : ''}${s}${/\w$/.test(s) ? ' ' : ''}`;
}

/** What is requested: one operation, or write access to a resource. */
const asked = (t: Ticket, repo: string) => (t.action ? tr`run ${t.action.name}` : tr`write to ${repo}`);

/**
 * What the service was about to do. Pushing code is described in plain words; anything else shows the request itself.
 */
const wanted = (t: Ticket, repo: string) =>
  t.request.startsWith('git push') ? tr`Push code to ${repo}` : tr`Send a write request to ${repo}`;

export interface TicketFacts {
  /** How a resource is called in threads. */
  repo: string;
  roles: string[];
  people: IdentityKey[];
  /** Those in people whose names are known. */
  names: string[];
  sensitive: boolean;
}

export function ticketNotice(t: Ticket, o: TicketFacts): TicketNotice {
  const { repo, people } = o;
  const who = t.commander.name;
  const approver = anyOf(o.names);
  const long: CardButton[] = [
    ...(t.job
      ? [
          {
            label: tr`Always approve this task`,
            value: 'job',
            confirm: tr`Every future run of the scheduled task "${t.job.title}" can write to ${repo}${t.action ? tr`, including operations with different parameters` : ''} without further approval. This ends when the task's instructions are changed or the task is deleted.`,
          },
        ]
      : []),
    {
      label: tr`Approve ${who} long-term`,
      value: 'person',
      confirm: tr`${who} will have write access to ${repo} for ${PERSON_DAYS} days without further approval.`,
    },
    ...o.roles.map((r) => ({
      label: tr`Approve the ${r} role long-term`,
      value: `role:${r}`,
      confirm: tr`All members of the ${r} role, including those who join later, will have long-term write access to ${repo}.`,
    })),
  ];
  const { action } = t;
  const lines = action
    ? [tr`Operation: ${action.name}`, ...paramLines(action), sentences(ONCE, EXPIRES)]
    : [
        tr`Operation: ${wanted(t, repo)}. ${SCOPE} ${EXPIRES}`,
        ...(o.sensitive ? [tr`This is a sensitive repository.`] : []),
      ];
  const what = action
    ? [tr`Resource: ${resourceText(t.ref)}`]
    : [tr`Repository: ${resourceText(t.ref)}`, tr`Request: ${t.request}`];
  const card: Card = {
    id: t.id,
    tone: 'waiting',
    title: tr`${who} requests to ${asked(t, repo)}`,
    lines,
    panels: [
      { title: tr`Long-term approval (admins only)`, lines: [], buttons: long },
      { title: tr`Details`, lines: [...what, tr`Approval request: ${t.id}`] },
    ],
    buttons: [
      { label: tr`Approve once`, value: 'once', style: 'primary' },
      { label: tr`Reject`, value: 'reject', style: 'danger' },
    ],
  };
  return {
    title: tr`Waiting for approval from ${approver}`,
    lines: [
      action
        ? tr`${who} is not allowed to run ${action.name}. Continues once approved by ${approver}. ${EXPIRES}`
        : tr`${who} does not have write access to ${repo}. Continues once approved by ${approver}. ${SCOPE} ${EXPIRES}`,
    ],
    card,
    people,
  };
}

/** The private-chat card after it has been handled: no buttons, just the result and who handled it. */
export function decidedCard(t: Ticket, repo: string, text: string): Card {
  const ok = t.status !== 'rejected';
  return {
    id: t.id,
    tone: ok ? 'done' : 'info',
    title: tr`${t.commander.name} requests to ${asked(t, repo)}`,
    lines: [...(t.action ? paramLines(t.action) : []), tr`${text}. Handled by: ${t.decidedBy?.name ?? tr`an admin`}`],
    panels: [],
    buttons: [],
  };
}

export interface OpenFacts {
  /** Written into the card id: which group and which bot. */
  key: string;
  space: SpaceInfo;
  people: IdentityKey[];
  /** Those in people whose names are known. */
  names: string[];
  /** What bots other than the first are called (D-88). */
  bot: string | undefined;
}

export function openNotice({ key, space, people, names, bot }: OpenFacts): TicketNotice {
  const n = space.members.length;
  const who = n
    ? `${space.members
        .slice(0, 20)
        .map((m) => m.name)
        .join(tr`, `)}${n > 20 ? tr` and others (${n} in total)` : ''}`
    : tr`(cannot read the member list)`;
  const it = bot ? tr`the bot "${bot}"` : tr`the bot`;
  const effect = tr`Once enabled, all members of this group, including those who join later, can read all business repositories and team notes through ${it}, except sensitive repositories.`;
  const card: Card = {
    id: `open:${key}`,
    tone: 'waiting',
    title: bot ? tr`Group "${space.name}" requests to enable ${it}` : tr`Group "${space.name}" requests to be enabled`,
    lines: [effect, tr`Current members: ${who}`],
    panels: [],
    buttons: [
      {
        label: tr`Enable`,
        value: 'open',
        style: 'primary',
        confirm: tr`Once enabled, members of "${space.name}" can use ${it}.`,
      },
    ],
  };
  const admin = anyOf(names, tr`an admin`);
  const title = bot
    ? tr`Waiting for ${admin} to enable ${it} in this group`
    : tr`This group is not enabled yet. Waiting for ${admin}`;
  return { title, lines: [effect, tr`This task continues automatically once enabled.`], card, people };
}

/** Someone without authorization uses a bot in direct mode: it works after an admin clicks once. */
export function useNotice(who: string, key: IdentityKey, people: IdentityKey[], names: string[]): TicketNotice {
  const effect = tr`Once authorized, this member can have the agent do anything the logged-in user of this machine is allowed to do, but cannot authorize others or change settings.`;
  const card: Card = {
    id: `use:${key}`,
    tone: 'waiting',
    title: tr`${who} requests to use the bot`,
    lines: [tr`This is direct mode: there is no sandbox and no approval.`, effect],
    panels: [],
    buttons: [{ label: tr`Authorize`, value: 'allow', style: 'primary', confirm: effect }],
  };
  const lines = [tr`${who} is not authorized yet. This task continues automatically once authorized.`];
  return { title: tr`Waiting for authorization from ${anyOf(names, tr`an admin`)}`, lines, card, people };
}

export function usedCard(card: string, by: string, who: string): Card {
  const lines = [tr`Handled by: ${by}. This can be revoked under Members in the admin console.`];
  return { id: card, tone: 'done', title: tr`${who} is now authorized to use the bot`, lines, panels: [], buttons: [] };
}

export function openedCard(card: string, by: string, group: string, bot?: string): Card {
  return {
    id: card,
    tone: 'done',
    title: tr`Group "${group}" enabled${bot ? tr` for the bot "${bot}"` : ''}`,
    lines: [tr`Handled by: ${by}`],
    panels: [],
    buttons: [],
  };
}
