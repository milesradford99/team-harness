// Permissions and approvals (D-54, D-55): the gateway asks whether something is allowed; the session layer starts and
// ends turns, handles card clicks and looks up permissions.
// There are only two ways to change long-term permissions: an admin clicking a card in person (clicks.ts), and commands
// on the machine (grants.ts). INV-12
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccessDesk,
  AccessRequest,
  AccessVerdict,
  Authorizer,
  Card,
  GroupKey,
  Identity,
  PressResult,
  ResourceRef,
  SpaceInfo,
  Ticket,
  TicketNotice,
  TurnStart,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { allowOnce, MAX_WAITING, tooLong, useOnce } from './actions.ts';
import { anyOf, openNotice } from './cards.ts';
import { claim } from './claim.ts';
import { Clicks } from './clicks.ts';
import { Explain } from './explain.ts';
import { Jobs } from './jobs.ts';
import { knownOf, near, noticeOf } from './notice.ts';
import { Relations } from './relations.ts';
import { botObject, group, identityKey, job, Names, placeKey, Rules, res, resourceText, turn, user } from './rules.ts';
import { Tickets } from './tickets.ts';

export interface AccessOptions {
  db: DatabaseSync;
  /**
   * A turn is blocked on approval: either a new request was opened, or it hit an older one nobody has handled yet (then
   * turnId is not the turn on that request).
   */
  onTicket?: (ticket: Ticket, notice: TicketNotice, turnId: number) => void;
  /**
   * Cards that are not approvals, such as drafts of connection settings and notices to admins, are offered to it first;
   * it returns undefined for cards it does not know.
   */
  adminCards?: (card: string, button: string, by: Identity) => PressResult | undefined;
  /** For tests: the current time. */
  now?: () => number;
}

const HONEST = tr`Do not retry and do not work around this. Finish the rest, then state plainly that this step was not done and why.`;

const NO_PRIVATE = tr`Private chat is only for members of an enabled group, and you were not found in any. Join an enabled group first, or contact an admin.`;
const UNSURE_PRIVATE = tr`Cannot confirm right now whether you are in an enabled group. Try again later or contact an admin.`;

class Access implements AccessDesk, Authorizer {
  readonly #rel: Relations;
  readonly #rules: Rules;
  readonly #tickets: Tickets;
  readonly #names: Names;
  readonly #explain: Explain;
  readonly #clicks: Clicks;
  readonly jobs: Jobs;
  /** The enabled group each person was last found in. */
  readonly #seenIn = new Map<string, GroupKey>();
  readonly #onTicket: AccessOptions['onTicket'];
  readonly #adminCards: AccessOptions['adminCards'];

  constructor(o: AccessOptions) {
    const rel = new Relations(o.db, o.now);
    const rules = new Rules(rel);
    const tickets = new Tickets(o.db, rel.now);
    const names = new Names(o.db);
    const explain = new Explain(rules, names);
    this.#rel = rel;
    this.#rules = rules;
    this.#tickets = tickets;
    this.#names = names;
    this.#explain = explain;
    this.jobs = new Jobs(rules, names);
    this.#clicks = new Clicks({ rules, tickets, names, explain });
    this.#onTicket = o.onTicket;
    this.#adminCards = o.adminCards;
  }

  // ---- Asked by the gateway ----

  registered = (ref: ResourceRef) => this.#rules.objects(ref) !== undefined;

  grounds: Authorizer['grounds'] = (req, ref, access) => {
    if (access === 'write' && req.readOnly) return undefined;
    const e = access === 'read' ? this.#rules.whyRead(req.turnId, ref) : this.#rules.whyWrite(req.turnId, ref);
    return e && { by: e.by, ...(e.ticket ? { ticket: e.ticket } : {}) };
  };

  authorize(req: AccessRequest): AccessVerdict {
    const { need } = req;
    if (need.kind === 'web') {
      const host = this.#rel.find({ relation: 'hosts', object: turn(req.turnId) })[0]?.subject;
      if (host && !this.#rules.sensitive(host.slice('group:'.length))) return { decision: 'allow' };
      return {
        decision: 'deny',
        reason: tr`This group can read sensitive repositories, so it cannot access ${need.host} or other sites that are not allowed. If you need it, ask in another group.`,
      };
    }
    const name = resourceText(need.ref);
    const grounds = this.grounds(req, need.ref, need.access);
    if (grounds) return { decision: 'allow', grounds };
    if (!this.#rules.canRead(req.turnId, need.ref)) {
      return {
        decision: 'deny',
        reason: tr`This group does not have read access to ${name}; this has nothing to do with the requester. Send /scope in the thread to see what can be read. An admin can change it in the admin console. ${HONEST}`,
      };
    }
    if (req.readOnly) {
      return {
        decision: 'deny',
        reason: tr`This session is read-only and cannot change anything or ask for approval. Answer with what you have.`,
      };
    }
    const once = need.action && useOnce(this.#rel, req, need.ref, need.action);
    if (once) return { decision: 'allow', grounds: once };
    return this.#missingWrite(req, need.ref);
  }

  /** Missing write access: if there is already a request, report its state; otherwise open one. */
  #missingWrite(req: AccessRequest, ref: ResourceRef): AccessVerdict {
    const what = tr`${req.commander.name} does not have write access to ${resourceText(ref)}`;
    const action = req.need.kind === 'resource' ? req.need.action : undefined;
    if (action && tooLong(action)) {
      return {
        decision: 'deny',
        reason: tr`${what}, and the parameters are too long to show in full on an approval card. Split this into several runs. ${HONEST}`,
      };
    }
    const approvers = this.#rules.approvers(ref);
    if (!approvers.length) {
      return {
        decision: 'deny',
        reason: tr`${what}, and nobody can approve it: no admin has been set (one can be assigned in the admin console). ${HONEST}`,
      };
    }
    const asked = {
      sessionKey: req.sessionKey,
      turnId: req.turnId,
      commander: req.commander,
      ref,
      request: req.request,
      ...(action ? { action } : {}),
      ...this.jobs.of(req.turnId),
    };
    const old = this.#tickets.standing(asked);
    if (old?.status === 'rejected') {
      return { decision: 'deny', ticket: old.id, reason: tr`${what}, and this request was rejected. ${HONEST}` };
    }
    if (!old && action && this.#tickets.waitingActions(req.sessionKey) >= MAX_WAITING) {
      return {
        decision: 'deny',
        reason: tr`${what}, and ${MAX_WAITING} operations are already waiting for approval. Wait until they are handled. ${HONEST}`,
      };
    }
    const t = old ?? this.#tickets.open(asked);
    if (t.status === 'waiting') this.#onTicket?.(t, this.#notice(t), req.turnId);
    const state =
      t.status === 'approved'
        ? tr`The request was approved. The permission takes effect in the next turn, which starts automatically; writing is still not possible in this turn`
        : tr`Approval has been requested from ${anyOf(this.#known(near(approvers, req.commander.channel)))}. The card in the thread shows its state, so there is no need to mention it in the answer. A new turn starts automatically once approved; then ${action ? tr`run it again with exactly the same parameters` : tr`do this step again`}`;
    return { decision: 'deny', ticket: t.id, reason: tr`${what}. ${state}. ${HONEST}` };
  }

  #notice = (t: Ticket) => noticeOf(t, { rules: this.#rules, names: this.#names, explain: this.#explain });

  #known = (people: string[]) => knownOf(this.#names, people);

  // ---- Asked by the session layer ----

  room(g: GroupKey, space: SpaceInfo | undefined, _who: Identity, app?: string): ReturnType<AccessDesk['room']> {
    if (!space)
      return {
        ok: false,
        reason: tr`Cannot confirm whether this group has external members, so it is not served for now. Try again later or contact an admin.`,
      };
    this.#names.remember(g, space.name);
    for (const m of space.members) {
      const key = identityKey(m);
      if (this.#names.known(key) !== m.name) this.#names.remember(key, m.name);
    }
    if (space.external)
      return { ok: false, reason: tr`This group has external members and cannot be used. Ask in an internal group.` };
    if (this.#rules.serves(g, app)) return { ok: true };
    const admins = this.#rules.admins();
    if (!admins.length) {
      return {
        ok: false,
        reason: tr`This group is not enabled and no admin has been set. Ask whoever deployed the service to open the admin console on the machine running it and assign an admin under Members.`,
      };
    }
    const people = near(admins, g.slice(0, g.indexOf(':')));
    const bot = app && this.#names.of(botObject(app));
    const notice = openNotice({ key: placeKey(g, app), space, people, names: this.#known(people), bot });
    return { ok: false, reason: notice.title, notice };
  }

  async privateRoom(
    chat: GroupKey,
    who: Identity,
    look: (space: string) => Promise<SpaceInfo>,
    app?: string,
  ): ReturnType<AccessDesk['privateRoom']> {
    const key = identityKey(who);
    const last = this.#seenIn.get(key);
    // Start with the group the person was last found in; most of the time one lookup is enough.
    const open = this.#rules.openedIn(who.channel).filter((g) => this.#rules.serves(g, app));
    const groups = open.sort((a, b) => Number(b === last) - Number(a === last));
    let unknown = false;
    for (const g of groups) {
      const space = await look(g.slice(who.channel.length + 1)).catch(() => undefined);
      unknown ||= !space;
      const me = space && !space.external && space.members.find((m) => identityKey(m) === key);
      if (!me) continue;
      this.#seenIn.set(key, g);
      this.#names.remember(chat, tr`Private chat with ${me.name}`);
      return { ok: true };
    }
    return { ok: false, reason: unknown ? UNSURE_PRIVATE : NO_PRIVATE };
  }

  beginTurn(t: TurnStart): Ticket[] {
    this.#names.remember(identityKey(t.commander), t.commander.name);
    if (t.job) this.#names.remember(job(t.job.id), t.job.title);
    let claimed: Ticket[] = [];
    this.#rel.transaction(() => {
      const brain = { by: 'brain' };
      this.#rel.add({ subject: group(t.group), relation: 'hosts', object: turn(t.turnId) }, brain);
      this.#rel.add({ subject: user(identityKey(t.commander)), relation: 'commands', object: turn(t.turnId) }, brain);
      if (t.job) this.#rel.add({ subject: job(t.job.id), relation: 'lends', object: turn(t.turnId) }, brain);
      if (!t.redo) return;
      claimed = this.#tickets.claim(t.sessionKey, t.commander).map(({ ticket, once }) => {
        // "Only this time" covers only this turn (INV-08). For long-term choices the relation was already added at
        // approval.
        const from = { by: ticket.decidedBy ? identityKey(ticket.decidedBy) : 'brain', ticket: ticket.id };
        const { action, ref } = ticket;
        if (once && action) allowOnce(this.#rel, t.turnId, { ...ticket, action }, from);
        else if (once) this.#rel.add({ subject: turn(t.turnId), relation: 'writer', object: res(ref) }, from);
        return ticket;
      });
    });
    return claimed;
  }

  endTurn(turnId: number) {
    const mine = [...this.#rel.find({ object: turn(turnId) }), ...this.#rel.find({ subject: turn(turnId) })];
    for (const e of mine) this.#rel.remove(e, 'brain');
  }

  rejections = (sessionKey: string) => this.#tickets.rejections(sessionKey);

  sensitive = (g: GroupKey) => this.#rules.sensitive(g);

  exclusive = (g: GroupKey) => this.#rules.exclusive(g);

  host: AccessDesk['host'] = (g, bot, by) => {
    if (!this.#rules.opened(g)) return false;
    if (by) this.#rules.serve(g, bot, by);
    return true;
  };

  placeOf = (g: GroupKey) => this.#names.place(g);

  nameOf = (ref: ResourceRef) => this.#explain.short(ref);

  canRead = (g: GroupKey, ref: ResourceRef) => this.#rules.groupCanRead(g, ref);

  readable = (g: GroupKey) => this.#rules.only((ref) => this.#rules.groupCanRead(g, ref));

  claim: AccessDesk['claim'] = (g, by, ref) => claim(this.#rules, g, by, ref);

  press(card: string, button: string, by: Identity): PressResult {
    return this.#adminCards?.(card, button, by) ?? this.#clicks.press(card, button, by);
  }

  // ---- Permission lookups ----

  query(text: string, g: GroupKey): string | Card | undefined {
    const t = text.trim();
    if (/^\/scope$/i.test(t)) return this.#explain.scope(g);
    const asked = /^\/why(?:\s+(.+))?$/i.exec(t);
    const spoken = /^(?:谁(?:能|可以)[写改]|who can (?:write to|write|change|edit)\s)\s*([^\s，。]+?)\s*[？?]?$/i.exec(
      t,
    );
    const name = asked ? asked[1] : spoken?.[1];
    if (!name) return asked ? tr`Specify a repository, for example: /why order-service` : undefined;
    const found = this.#explain.match(name, (ref) => this.#rules.groupCanRead(g, ref));
    if (found.length === 1) return this.#explain.why(found[0] as ResourceRef);
    if (found.length)
      return tr`Several repositories share this name. Use the full name: ${found.map(resourceText).join(tr`, `)}`;
    // "Who can write …" may also be ordinary talk; if no repository matches, leave it to the agent.
    return asked ? tr`Repository ${name} is not connected, or this group does not have read access to it.` : undefined;
  }
}

/** Rules for sandboxed bots: the group must be enabled, and writing needs a grant or an approval. */
export function createAccess(o: AccessOptions): AccessDesk & Authorizer {
  return new Access(o);
}
