// Card clicks (D-54, D-55): who may click, and what changes. Approval requests accept the resource's owners and admins;
// long-term permissions accept only an admin in person (INV-12).
import type { Identity, PressResult, ResourceRef, Ticket } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { anyOf, decidedCard, openedCard, PERSON_DAYS } from './cards.ts';
import type { Explain } from './explain.ts';
import {
  ALL,
  BUSINESS,
  botObject,
  group,
  identityKey,
  job,
  type Names,
  parsePlace,
  parseResource,
  type Rules,
  res,
  user,
} from './rules.ts';
import { type Choice, STATUS_TEXT, type Tickets } from './tickets.ts';

const DAY = 24 * 60 * 60 * 1000;
const no = (text: string): PressResult => ({ ok: false, text });

/** Shown to the person who clicked, and written on the handled card. */
function decidedText(t: Ticket, button: string, role: string | undefined): string {
  if (role) return tr`Approved long-term for the ${role} role`;
  if (button === 'reject') return tr`Rejected`;
  if (button === 'have') return tr`Approved: ${t.commander.name} already has a long-term permission`;
  if (button === 'person') return tr`Approved for ${t.commander.name}, valid for ${PERSON_DAYS} days`;
  return button === 'job'
    ? tr`Approved for every future run of the scheduled task "${t.job?.title}"`
    : tr`Approved for this time only`;
}

export class Clicks {
  readonly #o: { rules: Rules; tickets: Tickets; names: Names; explain: Explain };

  constructor(o: { rules: Rules; tickets: Tickets; names: Names; explain: Explain }) {
    this.#o = o;
  }

  /** Names of those who can approve; people whose names are unknown are left out. */
  #approvers(ref: ResourceRef): string {
    return anyOf(this.#o.rules.approvers(ref).flatMap((a) => this.#o.names.known(a) ?? []));
  }

  press(card: string, button: string, by: Identity): PressResult {
    this.#o.names.remember(identityKey(by), by.name);
    if (card.startsWith('open:'))
      return button === 'open' ? this.#open(card.slice('open:'.length), by) : no(tr`This action does not exist`);
    if (card.startsWith('why:')) return this.#revoke(parseResource(card.slice('why:'.length)), button, by);
    return this.#decide(card, button, by);
  }

  /** Only an admin in person can change long-term permissions (INV-12). */
  #onlyAdmin(by: Identity): PressResult | undefined {
    return this.#o.rules.isAdmin(identityKey(by))
      ? undefined
      : no(tr`Not applied: only admins can change long-term permissions`);
  }

  /**
   * When a bot other than the first is enabled in a group that is not enabled yet, the group is enabled too: what can
   * be read is decided per group.
   */
  #open(key: string, by: Identity): PressResult {
    const refused = this.#onlyAdmin(by);
    if (refused) return refused;
    const { rules, names } = this.#o;
    const { group: g, app } = parsePlace(key);
    if (rules.serves(g, app)) return no(tr`This group is already enabled`);
    const from = { by: identityKey(by) };
    if (!rules.opened(g)) rules.rel.add({ subject: group(g), relation: 'reader', object: BUSINESS }, from);
    if (app) rules.rel.add({ subject: group(g), relation: 'uses', object: botObject(app) }, from);
    return {
      ok: true,
      text: tr`Enabled`,
      card: openedCard(`open:${key}`, by.name, names.of(g), app && names.of(botObject(app))),
      opened: key,
    };
  }

  #revoke(ref: ResourceRef, button: string, by: Identity): PressResult {
    const refused = this.#onlyAdmin(by);
    if (refused) return refused;
    const e = this.#o.rules.rel.byId(Number(/^revoke:(\d+)$/.exec(button)?.[1]));
    if (!e || !['writer', 'owner'].includes(e.relation) || e.object === ALL)
      return no(tr`This permission no longer exists`);
    this.#o.rules.rel.remove(e, identityKey(by));
    const what = tr`${this.#o.explain.object(e.subject)}'s permission on ${this.#o.explain.object(e.object)}`;
    const card = { ...this.#o.explain.why(ref), note: tr`${by.name} revoked ${what}, effective immediately.` };
    return { ok: true, text: tr`Revoked ${what}`, card };
  }

  #decide(id: string, button: string, by: Identity): PressResult {
    const t = this.#o.tickets.get(id);
    if (!t) return no(tr`Not applied: this request does not exist`);
    if (button === 'have') return this.#held(t);
    if (!this.#o.rules.canApprove(identityKey(by), t.ref)) {
      return no(tr`Not applied: this must be handled by ${this.#approvers(t.ref)}`);
    }
    if (t.status !== 'waiting') return no(tr`This request has already been handled (${STATUS_TEXT[t.status]})`);
    const role = button.startsWith('role:') ? button.slice('role:'.length) : undefined;
    if (!['once', 'person', 'reject'].includes(button) && !role && !(button === 'job' && t.job))
      return no(tr`This action does not exist`);
    const refused = button === 'person' || button === 'job' || role ? this.#lasting(t, button, role, by) : undefined;
    if (refused) return refused;
    return this.#decided(t, button as Choice | 'reject', by, role);
  }

  /**
   * A long-term permission was granted elsewhere while this was waiting (D-112): nothing extra is granted, it just need
   * not wait any longer. It counts as handled by whoever granted that permission; the person clicking has no say.
   */
  #held(t: Ticket): PressResult {
    const { rules, names } = this.#o;
    const why = t.status === 'waiting' ? rules.lasting(identityKey(t.commander), t.job?.id, t.ref) : undefined;
    if (!why) return no(tr`Not applied: no matching long-term permission was found`);
    const [channel = '', ...id] = why.by.split(':');
    return this.#decided(t, 'have', { channel, id: id.join(':'), name: names.of(why.by) });
  }

  #decided(t: Ticket, choice: Choice | 'reject', by: Identity, role?: string): PressResult {
    this.#o.tickets.decide(t.id, by, choice);
    const done = this.#o.tickets.get(t.id) as Ticket;
    const repo = this.#o.explain.short(t.ref);
    const text = decidedText(t, choice, role);
    return { ok: true, text, ticket: done, card: decidedCard(done, repo, text) };
  }

  /** Only admins can grant long-term permissions (INV-12). */
  #lasting(t: Ticket, button: string, role: string | undefined, by: Identity): PressResult | undefined {
    const refused = this.#onlyAdmin(by);
    if (refused) return refused;
    if (role) return this.#grantRole(t, role, by);
    if (button === 'job') this.#grantJob(t, by);
    else this.#grantPerson(t, by);
    return undefined;
  }

  #grantJob(t: Ticket, by: Identity) {
    const from = { by: identityKey(by), ticket: t.id };
    if (t.job) this.#o.rules.rel.add({ subject: job(t.job.id), relation: 'writer', object: res(t.ref) }, from);
  }

  #grantPerson(t: Ticket, by: Identity) {
    this.#o.rules.rel.add(
      { subject: user(identityKey(t.commander)), relation: 'writer', object: res(t.ref) },
      { by: identityKey(by), ticket: t.id, expiresAt: this.#o.rules.rel.now() + PERSON_DAYS * DAY },
    );
  }

  /** Only roles the requester is in can be granted; the card lists only those. */
  #grantRole(t: Ticket, role: string, by: Identity): PressResult | undefined {
    const member = { subject: user(identityKey(t.commander)), relation: 'member', object: `role:${role}` } as const;
    if (!this.#o.rules.rel.find(member).length) return no(tr`${t.commander.name} is not in the ${role} role`);
    this.#o.rules.rel.add(
      { subject: `role:${role}`, relation: 'writer', object: res(t.ref) },
      { by: identityKey(by), ticket: t.id },
    );
    return undefined;
  }
}
