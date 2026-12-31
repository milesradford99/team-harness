// Commands on the machine that change long-term permissions (D-55, D-60, INV-12): only people who can log in to the
// service's machine can use them. Every method returns one sentence describing the result.
import type { DatabaseSync } from 'node:sqlite';
import type { GroupKey, IdentityKey, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { PERSON_DAYS } from './cards.ts';
import { Explain } from './explain.ts';
import { type Relation, Relations, type Triple } from './relations.ts';
import {
  ALL,
  BUSINESS,
  botObject,
  DIRECT,
  group,
  NAMED,
  Names,
  OPEN,
  parseResource,
  Rules,
  res,
  TOOLS,
  user,
  validName,
} from './rules.ts';

/**
 * Who can use a tool: all enabled groups; only certain groups; or sensitive, which is also limited to certain groups
 * and restricts website access for those groups.
 */
export type ToolLevel = 'all' | 'named' | 'sensitive';
const SETS: Record<ToolLevel, string> = { all: OPEN, named: NAMED, sensitive: ALL };
export type Verb = 'read' | 'write' | 'own' | 'member';
const RELATION: Record<Verb, Relation> = { read: 'reader', write: 'writer', own: 'owner', member: 'member' };
const DAY = 24 * 60 * 60 * 1000;

const IDENTITY = /^[a-z][\w-]*:[^\s:]+$/;

export class Grants {
  readonly #rel: Relations;
  readonly #rules: Rules;
  readonly #explain: Explain;
  /** Who typed the command, such as `cli:alice`. */
  readonly #by: string;

  constructor(db: DatabaseSync, by: string) {
    this.#rel = new Relations(db);
    this.#rules = new Rules(this.#rel);
    this.#explain = new Explain(this.#rules, new Names(db));
    this.#by = by;
  }

  admins = (): IdentityKey[] => this.#rules.admins();

  /** Who may change long-term permissions: admins, and people working on the service's machine (INV-12). */
  isAdmin = (who: IdentityKey): boolean => this.#rules.isAdmin(who);

  setAdmin(who: IdentityKey, on: boolean): string {
    const t = { subject: user(person(who)), relation: 'owner', object: ALL } as const;
    if (on) this.#rel.add(t, { by: this.#by });
    else if (!this.#rel.remove(t, this.#by)) return tr`${who} is not an admin.`;
    return on ? tr`${who} is now an admin.` : tr`${who} is no longer an admin.`;
  }

  /** People authorized to use direct mode, not including admins. */
  users = (): IdentityKey[] => this.#rules.users();

  /** Who may use direct mode: admins and authorized people. */
  mayUse = (who: IdentityKey): boolean => this.#rules.mayUse(who);

  /** Direct mode: may use it, but may not authorize others or change settings. */
  setUser(who: IdentityKey, on: boolean): string {
    const t = { subject: user(person(who)), relation: 'member', object: DIRECT } as const;
    if (on) this.#rel.add(t, { by: this.#by });
    else if (!this.#rel.remove(t, this.#by)) return tr`${who} is not authorized yet.`;
    return on ? tr`${who} is now authorized.` : tr`${who} is no longer authorized.`;
  }

  /**
   * Enables or disables a bot other than the first (D-88) in a group. If the group is not enabled yet, enabling the bot
   * enables the group too.
   */
  useBot(g: GroupKey, app: string, on: boolean) {
    const t = { subject: group(person(g)), relation: 'uses', object: botObject(app) } as const;
    if (!on) return void this.#rel.remove(t, this.#by);
    if (!this.#rules.opened(g)) this.open(g);
    this.#rules.serve(g, app, this.#by);
  }

  /**
   * Can read sensitive resources, or can use tools limited to certain groups: such a group cannot be the team group
   * (D-101).
   */
  exclusive = (g: GroupKey): boolean => this.#rules.exclusive(g);

  /** A bot was removed: if it is added again later, every group must enable it again. */
  dropBot(app: string) {
    for (const e of this.#rel.find({ relation: 'uses', object: botObject(app) })) this.#rel.remove(e, this.#by);
  }

  /**
   * Registers the resources of a system, replacing those registered before. Existing grants stay: without a registered
   * resource they have no effect.
   */
  register(system: string, resources: string[], sensitive: string[]) {
    checkNames(resources, sensitive);
    this.#rel.transaction(() => {
      this.#clear(system);
      const add = (name: string, set: string) =>
        this.#rel.add({ subject: res({ system, name }), relation: 'in', object: set }, { by: this.#by });
      if (!this.#rel.find({ subject: BUSINESS, object: ALL }).length) {
        this.#rel.add({ subject: BUSINESS, relation: 'in', object: ALL }, { by: this.#by });
      }
      for (const r of resources) add(r, BUSINESS);
      for (const r of sensitive) add(r, ALL);
    });
  }

  /**
   * Registers all enabled tools (D-79), replacing those registered before. Grants to groups and people stay as well.
   */
  registerTools(tools: { name: string; level: ToolLevel }[]) {
    checkNames(
      tools.map((t) => t.name),
      [],
    );
    this.#rel.transaction(() => {
      this.#clear(TOOLS);
      for (const set of [OPEN, NAMED]) this.#rel.add({ subject: set, relation: 'in', object: ALL }, { by: this.#by });
      for (const { name, level } of tools) {
        this.#rel.add({ subject: res({ system: TOOLS, name }), relation: 'in', object: SETS[level] }, { by: this.#by });
      }
    });
  }

  /** Which groups were individually given read access to this resource, whether or not it is registered now. */
  readers = (system: string, name: string): GroupKey[] =>
    this.#rel.find({ relation: 'reader', object: res({ system, name }) }).map((e) => e.subject.slice('group:'.length));

  /**
   * Gives a group the use of a tool, or takes it back. Works for disabled tools too, which are not registered; it takes
   * effect when they are enabled again.
   */
  letUse(g: GroupKey, tool: string, on: boolean) {
    const t = { subject: group(person(g)), relation: 'reader', object: res({ system: TOOLS, name: tool }) } as const;
    if (on) this.#rel.add(t, { by: this.#by });
    else this.#rel.remove(t, this.#by);
  }

  unregister(system: string) {
    this.#rel.transaction(() => this.#clear(system));
  }

  #clear(system: string) {
    for (const r of this.#rules.registered().filter((x) => x.startsWith(`${system}/`))) {
      for (const e of this.#rel.find({ subject: `res:${r}`, relation: 'in' })) this.#rel.remove(e, this.#by);
    }
  }

  /**
   * Changes the level of one resource without touching the rest of the system; without a level it is no longer
   * registered (local projects, D-87).
   * open: everyone can read it, but it is not a business repository, so people with long-term write access to all
   * business repositories cannot write to it.
   */
  setLevel(ref: ResourceRef, level: 'business' | 'sensitive' | 'open' | undefined) {
    const subject = res(ref);
    this.#rel.transaction(() => {
      for (const e of this.#rel.find({ subject, relation: 'in' })) this.#rel.remove(e, this.#by);
      const object = { business: BUSINESS, sensitive: ALL, open: OPEN }[level as 'business'];
      if (!object) return;
      if (object !== ALL && !this.#rel.find({ subject: object, object: ALL }).length) {
        this.#rel.add({ subject: object, relation: 'in', object: ALL }, { by: this.#by });
      }
      this.#rel.add({ subject, relation: 'in', object }, { by: this.#by });
    });
  }

  isSensitive = (ref: ResourceRef): boolean => this.#rules.isSensitive(ref);

  /**
   * A local project moved to a code platform: its writers and owners move to the new repository with the same expiry.
   * If the new repository is sensitive, groups that could read the project individually move too.
   */
  carry(from: ResourceRef, to: ResourceRef) {
    const sensitive = this.#rules.isSensitive(to);
    const kept = this.#rel
      .find({ object: res(from) })
      .filter((e) => e.relation === 'writer' || e.relation === 'owner' || (e.relation === 'reader' && sensitive))
      .filter((e) => !e.subject.startsWith('turn:'));
    this.#rel.transaction(() => {
      for (const { subject, relation, expiresAt } of kept) {
        const until = expiresAt === undefined ? {} : { expiresAt };
        this.#rel.add({ subject, relation, object: res(to) }, { by: this.#by, ...until });
      }
    });
  }

  open(g: GroupKey): string {
    this.#rel.add({ subject: group(person(g)), relation: 'reader', object: BUSINESS }, { by: this.#by });
    return tr`Group ${g} enabled. It can read all business repositories.`;
  }

  /** Write access for a person expires after 90 days by default; roles, groups and owners are long-term. */
  grant(who: string, verb: Verb, what: string, days?: number): string {
    const t = this.#triple(who, verb, what);
    const lasts = days ?? (verb === 'write' && t.subject.startsWith('user:') ? PERSON_DAYS : undefined);
    const until = lasts === undefined ? {} : { expiresAt: this.#rel.now() + lasts * DAY };
    this.#rel.add(t, { by: this.#by, ...until });
    return tr`Granted: ${this.#explain.object(t.subject)} ${VERB_TEXT[verb]} ${this.#explain.object(t.object)}${lasts === undefined ? '' : tr`, valid for ${lasts} days`}`;
  }

  revoke(who: string, verb: Verb, what: string): string {
    const t = this.#triple(who, verb, what);
    const text = `${this.#explain.object(t.subject)} ${VERB_TEXT[verb]} ${this.#explain.object(t.object)}`;
    return this.#rel.remove(t, this.#by) ? tr`Revoked: ${text}` : tr`This permission does not exist: ${text}`;
  }

  /** Revokes one record by number (as listed by AccessHistory.current). */
  drop(id: number): string {
    const e = this.#rel.byId(id);
    if (!e || !this.#rel.remove(e, this.#by)) return tr`This permission no longer exists`;
    return tr`Revoked: ${this.#explain.object(e.subject)}'s permission on ${this.#explain.object(e.object)}`;
  }

  why(name: string): string[] {
    const found = this.#explain.match(name, () => true);
    if (!found.length)
      throw new Error(
        tr`Repository ${name} is not connected. Connected: ${this.#rules.registered().join(tr`, `) || tr`none`}.`,
      );
    return found.flatMap((ref) => {
      const card = this.#explain.why(ref);
      return [card.title, ...card.lines.map((l) => `  ${l}`)];
    });
  }

  #triple(who: string, verb: Verb, what: string): Triple {
    const relation = RELATION[verb];
    if (!relation) throw new Error(tr`Invalid permission ${verb}. Use read, write, own or member.`);
    if (verb === 'read') return { subject: group(person(who)), relation, object: this.#target(what) };
    const subject = who.startsWith('role:') ? who : user(person(who));
    if (verb !== 'member') return { subject, relation, object: this.#target(what) };
    if (!what.startsWith('role:') || !validName(what.slice(5)))
      throw new Error(tr`Invalid role ${what}. It should look like role:<name>.`);
    return { subject, relation, object: what };
  }

  /**
   * What a permission applies to: `business` (all business resources), `system/resource` or `system/group/*`.
   * Unregistered names are refused, so that a typo is not mistaken for a working grant.
   */
  #target(what: string): string {
    if (what === '业务' || what === 'business') return BUSINESS;
    const id = what.toLowerCase();
    const known = this.#rules.registered();
    if (known.includes(id) || (!id.endsWith('/*') && this.#rules.objects(parseResource(id)))) return `res:${id}`;
    throw new Error(
      tr`Repository ${what} is not connected. Connected: ${known.join(tr`, `) || tr`none, run team-harness connect first`}.`,
    );
  }
}

/**
 * How resources are registered: `group/repository`, or a whole group as `group/*`. The two lists must not overlap, or a
 * sensitive repository would become readable by everyone.
 */
export function checkNames(resources: string[], sensitive: string[]) {
  const all = [...resources, ...sensitive].map((r) => r.toLowerCase());
  const bad = all.find((r) => !validName(r.replace(/\/\*$/, '')) || r.endsWith('.git'));
  if (bad)
    throw new Error(
      tr`Invalid repository ${bad}. It should look like shop/order-service, or shop/* for a whole group, without .git.`,
    );
  const twice = all.find((r, i) => all.indexOf(r) !== i);
  if (twice)
    throw new Error(
      tr`Repository ${twice} is listed twice. Each repository may appear only once; list sensitive repositories under sensitive only.`,
    );
}

const VERB_TEXT: Record<Verb, string> = {
  read: tr`can read`,
  write: tr`can write to`,
  own: tr`owns`,
  member: tr`joins`,
};

function person(who: string): string {
  if (who.startsWith('role:') || !IDENTITY.test(who))
    throw new Error(tr`Invalid ${who}. It should look like <channel>:<id>, for example feishu:on_xxx.`);
  return who;
}
