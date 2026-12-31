// The three fixed rules (D-55): whether a turn can read, whether it can write, and whether someone can approve. The
// rules are fixed here; admins can change relations but not the rules.
import type { DatabaseSync } from 'node:sqlite';
import type { GroupKey, Identity, IdentityKey, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Edge, Relations } from './relations.ts';

/** The set enabled groups can read by default. Sensitive resources are not in it, only in "all". */
export const BUSINESS = 'set:business';
/** Server-side tools are registered under this system: `tools/<tool>`, or `tools/<tool>/<resource>` (D-79). */
export const TOOLS = 'tools';
/**
 * Tools every enabled group can use, and the Harness repository stored on this machine (D-87). Separate from business
 * repositories, so that people with long-term write access to all business repositories do not also get to write
 * through tools or change team rules.
 */
export const OPEN = 'set:open';
/**
 * Tools limited to certain groups but not sensitive: groups that can use them can still access websites and record
 * notes. Not available in private chats.
 */
export const NAMED = 'set:named';
/** All resources. Whoever owns this is an admin. */
export const ALL = 'set:all';
/** People authorized to use direct mode. Admins need no separate authorization; sandbox mode ignores this. */
export const DIRECT = 'set:direct';

export const identityKey = (i: Identity): IdentityKey => `${i.channel}:${i.id}`;
export const user = (k: IdentityKey) => `user:${k}`;
export const group = (k: GroupKey) => `group:${k}`;
/** Private chats: the same for everyone, limited to reading the business set, with no grants of their own (D-69). */
export const isPrivate = (k: GroupKey) => /^[^:]+:dm:/.test(k);
/** Bots other than the first, by the id of their Feishu app (D-88). */
export const botObject = (app: string) => `bot:${app}`;
/** Which bot is enabled: just the group for the first bot, `group#app` for the others. */
export const placeKey = (g: GroupKey, app?: string) => (app ? `${g}#${app}` : g);
export function parsePlace(key: string): { group: GroupKey; app: string | undefined } {
  const [g = '', app] = key.split('#');
  return { group: g, app };
}
/** Scheduled tasks (D-103). */
export const job = (id: string) => `job:${id}`;
export const turn = (id: number) => `turn:${id}`;
/**
 * People working on the service's machine, through the command line or the admin console (INV-12), written `cli:<system
 * user>`. Being able to log in to that machine is equivalent to being an admin.
 * No channel is called cli, so an identity from a chat cannot pass for one.
 */
const onMachine = (who: IdentityKey) => who.startsWith('cli:');
/** Names are case-insensitive: many platforms treat names that differ only in case as the same. */
export const res = (r: ResourceRef) => `res:${r.system}/${r.name}`.toLowerCase();
export const resourceText = (r: ResourceRef) => `${r.system}/${r.name}`.toLowerCase();

/**
 * Resource names are limited to these characters: they appear on approval cards and are compared literally with
 * registered names.
 */
const SEGMENT = /^[\p{L}\p{N}_~+@.-]+$/u;
export const validName = (name: string) =>
  name.split('/').every((s) => SEGMENT.test(s) && s !== '.' && s !== '..' && !s.endsWith('.'));

export class Rules {
  readonly rel: Relations;

  constructor(rel: Relations) {
    this.rel = rel;
  }

  /**
   * Which objects decide the permissions of this resource. One registered on its own only uses its own record;
   * otherwise the nearest registered group (`shop/*`) applies, plus that group.
   * A `*` for a whole system is not accepted: the same repository often has other names (numeric ids in GitLab, `_all`
   * in log systems), which would bypass sensitive resources registered on their own.
   * If there is neither, it is not registered and this returns undefined.
   */
  objects(ref: ResourceRef): string[] | undefined {
    if (!validName(ref.name)) return undefined;
    const self = res(ref);
    if (this.#listed(self)) return [self];
    const parts = self.split('/');
    for (let n = parts.length - 1; n >= 2; n--) {
      const above = parts.slice(0, n).join('/');
      // `sensitive-repository/something` must not slip through under a registered group.
      if (this.#listed(above)) return undefined;
      const pattern = `${above}/*`;
      if (this.#listed(pattern)) return [self, pattern];
    }
    return undefined;
  }

  #listed = (object: string) => this.rel.find({ subject: object, relation: 'in' }).length > 0;

  /**
   * A group can read a resource if it was granted read access to it or to a set it is in. Groups with people from
   * outside the company never start a turn, so that is not checked again here.
   */
  groupCanRead(g: GroupKey, ref: ResourceRef): boolean {
    const objects = this.objects(ref);
    return !!objects && this.#reads(g, objects) !== undefined;
  }

  /**
   * In direct mode groups need not be enabled; private chats and groups can both use business resources, plus those
   * granted to the group individually.
   */
  placedIn = (g: GroupKey, ref: ResourceRef): boolean =>
    this.isIn(res(ref), BUSINESS) || this.rel.has(group(g), ['reader'], [res(ref)]);

  /**
   * Which grant allows the read. Private chats have no grants of their own; they rely on the resource being registered
   * in the business set.
   */
  #reads(g: GroupKey, objects: string[]): Edge | undefined {
    const open = objects.flatMap((o) => [BUSINESS, OPEN].flatMap((set) => this.#edges(o, set)))[0];
    if (isPrivate(g)) return open;
    const own = this.rel.because(group(g), ['reader'], objects);
    // Enabling a group grants reading the business set; tools available to all groups come with it.
    return own ?? (open?.object === OPEN ? this.rel.because(group(g), ['reader'], [BUSINESS]) : undefined);
  }

  /**
   * In direct mode groups need not be enabled: business repositories and tools for everyone are readable, while
   * sensitive ones and those limited to certain groups still depend on the group's grants (D-86).
   */
  whyDirect(g: GroupKey, ref: ResourceRef): Edge | undefined {
    const objects = this.objects(ref) ?? [];
    const open = objects.flatMap((o) => [BUSINESS, OPEN].flatMap((set) => this.#edges(o, set)))[0];
    return open ?? (isPrivate(g) ? undefined : this.rel.because(group(g), ['reader'], objects));
  }

  /** Rule 1: a turn can read what its group can read, no matter who the requester is (INV-04). */
  canRead = (turnId: number, ref: ResourceRef): boolean => this.whyRead(turnId, ref) !== undefined;

  /** Same as above, but returns the grant that allows it. */
  whyRead(turnId: number, ref: ResourceRef): Edge | undefined {
    const host = this.rel.find({ relation: 'hosts', object: turn(turnId) })[0]?.subject;
    const objects = this.objects(ref);
    return host && objects ? this.#reads(host.slice('group:'.length), objects) : undefined;
  }

  /**
   * Rule 2: a turn can write if it can read and either the requester (or one of their roles) can write to it or owns
   * it, the turn was granted temporary access, or it is a run of a scheduled task that was granted access (INV-03).
   */
  canWrite = (turnId: number, ref: ResourceRef): boolean => this.whyWrite(turnId, ref) !== undefined;

  /** Same as above, but returns the grant that allows it. */
  whyWrite(turnId: number, ref: ResourceRef): Edge | undefined {
    if (!this.canRead(turnId, ref)) return undefined;
    const objects = this.objects(ref) as string[];
    const commander = this.rel.find({ relation: 'commands', object: turn(turnId) })[0]?.subject;
    const lender = this.rel.find({ relation: 'lends', object: turn(turnId) })[0]?.subject;
    return (
      (commander ? this.rel.because(commander, ['writer', 'owner'], objects) : undefined) ??
      this.rel.because(turn(turnId), ['writer'], objects) ??
      (lender ? this.rel.because(lender, ['writer'], objects) : undefined)
    );
  }

  /** Excluding "only this time": which long-term grant lets this person, or this scheduled task, write now. */
  lasting(who: IdentityKey, jobId: string | undefined, ref: ResourceRef): Edge | undefined {
    const objects = this.objects(ref) ?? [];
    const own = this.rel.because(user(who), ['writer', 'owner'], objects);
    return own ?? (jobId === undefined ? undefined : this.rel.because(job(jobId), ['writer'], objects));
  }

  /** Rule 3: someone can approve if they (or one of their roles) own the resource or a set it is in. */
  canApprove(who: IdentityKey, ref: ResourceRef): boolean {
    const objects = this.objects(ref);
    return !!objects && (onMachine(who) || this.rel.has(user(who), ['owner'], objects));
  }

  isAdmin = (who: IdentityKey): boolean => onMachine(who) || this.rel.has(user(who), ['owner'], [ALL]);

  admins(): IdentityKey[] {
    return this.#people(this.rel.find({ relation: 'owner', object: ALL }).map((e) => e.subject));
  }

  /** People authorized individually to use direct mode. */
  users = (): IdentityKey[] =>
    this.#people(this.rel.find({ relation: 'member', object: DIRECT }).map((e) => e.subject));

  /** Whether someone may use direct mode. */
  mayUse = (who: IdentityKey): boolean =>
    this.isAdmin(who) || this.rel.find({ subject: user(who), relation: 'member', object: DIRECT }).length > 0;

  /** Who to ask for approval: the owners of the resource, or the admins if it has none. */
  approvers(ref: ResourceRef): IdentityKey[] {
    const owners = this.rel.on(['owner'], this.objects(ref) ?? []).filter((e) => e.object !== ALL);
    const people = this.#people(owners.map((e) => e.subject));
    return people.length ? people : this.admins();
  }

  #people(subjects: string[]): IdentityKey[] {
    const all = subjects.flatMap((s) => (s.startsWith('user:') ? [s] : this.rel.members(s)));
    return [...new Set(all)].map((s) => s.slice('user:'.length));
  }

  opened = (g: GroupKey): boolean => this.rel.find({ subject: group(g), relation: 'reader' }).length > 0;

  /**
   * Whether this bot can be used in this group: the group is enabled, and bots other than the first must also be
   * enabled there individually (INV-04, D-88).
   */
  serves = (g: GroupKey, app: string | undefined): boolean =>
    this.opened(g) &&
    (!app || this.rel.find({ subject: group(g), relation: 'uses', object: botObject(app) }).length > 0);

  /** Makes a bot other than the first available in this group (D-88). */
  serve = (g: GroupKey, app: string, by: string) =>
    this.rel.add({ subject: group(g), relation: 'uses', object: botObject(app) }, { by });

  /** Enabled groups in a channel. */
  openedIn = (channel: string): GroupKey[] => [
    ...new Set(
      this.rel
        .find({ relation: 'reader' })
        .filter((e) => e.subject.startsWith(`group:${channel}:`))
        .map((e) => e.subject.slice('group:'.length)),
    ),
  ];

  /**
   * A group that can read anything beyond business repositories and ordinary tools counts as able to read sensitive
   * resources.
   */
  sensitive = (g: GroupKey): boolean => this.#beyond(g, this.#plain);

  /**
   * The group was individually given something not everyone has: a sensitive resource, or a tool limited to certain
   * groups. Its results must not be moved to another group (D-101).
   */
  exclusive = (g: GroupKey): boolean =>
    this.#beyond(g, (object) => [BUSINESS, OPEN].some((set) => this.isIn(object, set)));

  /** Whether the group was granted read access to anything outside common. */
  #beyond(g: GroupKey, common: (object: string) => boolean): boolean {
    const plain = (object: string) => {
      if (object === BUSINESS) return true;
      if (!object.startsWith('res:') || object.endsWith('/*')) return common(object);
      return (this.objects(parseResource(object.slice(4))) ?? []).some(common);
    };
    return this.rel.find({ subject: group(g), relation: 'reader' }).some((e) => !plain(e.object));
  }

  #plain = (object: string) => [BUSINESS, OPEN, NAMED].some((set) => this.isIn(object, set));

  #edges = (object: string, set: string) => this.rel.find({ subject: object, relation: 'in', object: set });

  isIn = (object: string, set: string) => this.#edges(object, set).length > 0;

  isSensitive(ref: ResourceRef): boolean {
    return !(this.objects(ref) ?? []).some(this.#plain);
  }

  /** Registered resources, written `system/name`, or `system/group/*` when registered as a group. */
  registered(): string[] {
    return this.rel
      .find({ relation: 'in' })
      .filter((e) => e.subject.startsWith('res:'))
      .map((e) => e.subject.slice('res:'.length));
  }

  /** Individually registered resources that match; those registered as a group are not included. */
  only(can: (ref: ResourceRef) => boolean): ResourceRef[] {
    return this.registered()
      .filter((r) => !r.endsWith('/*'))
      .map(parseResource)
      .filter(can);
  }
}

/** Splits `system/name` into a resource. */
export function parseResource(text: string): ResourceRef {
  const at = text.indexOf('/');
  return { system: text.slice(0, at), name: text.slice(at + 1) };
}

/** Names of people, for display only. Permissions only look at `channel:id`. */
export class Names {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec('CREATE TABLE IF NOT EXISTS names (key TEXT PRIMARY KEY, name TEXT NOT NULL)');
  }

  remember(key: string, name: string) {
    // When the channel could not find a name it passes "User": that does not count as known and does not replace a name
    // remembered earlier.
    // People working on the machine are not members and are not added to the list.
    if (name === tr`User` || onMachine(key)) return;
    this.#db
      .prepare('INSERT INTO names (key, name) VALUES (?, ?) ON CONFLICT DO UPDATE SET name = excluded.name')
      .run(key, name);
  }

  known(key: string): string | undefined {
    const r = this.#db.prepare('SELECT name FROM names WHERE key = ?').get(key) as { name: string } | undefined;
    // Long and equal to the id: recorded in the past when no name could be found and the id was used instead. Does not
    // count as known.
    return r && !(r.name.length > 15 && key.endsWith(`:${r.name}`)) ? r.name : undefined;
  }

  /** A group or a private chat: private chats are remembered as "Private chat with someone". */
  place = (g: GroupKey): string => (isPrivate(g) ? (this.known(g) ?? tr`Private chat`) : tr`Group "${this.of(g)}"`);

  /** A person: the original id if never seen; for commands typed on the machine (`cli:`), the system user name. */
  of = (key: string): string =>
    onMachine(key) ? tr`${key.slice('cli:'.length)} (this machine)` : (this.known(key) ?? key);
}
