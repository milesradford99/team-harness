// Permission lookups (D-55): who can write, because of which record, and who approved it when. Answered straight from
// the relation table, never by the model.
import type { Card, GroupKey, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Edge } from './relations.ts';
import {
  ALL,
  BUSINESS,
  DIRECT,
  group,
  isPrivate,
  type Names,
  OPEN,
  parseResource,
  type Rules,
  resourceText,
  TOOLS,
} from './rules.ts';

const MAX_LIST = 30;
/** The most revoke buttons on one card. */
const MAX_REVOKE = 10;

const date = (ms: number) => new Date(ms).toLocaleDateString('sv-SE');
const clip = (names: string[]) =>
  names.length > MAX_LIST ? [...names.slice(0, MAX_LIST), tr`… ${names.length} in total`] : names;

export class Explain {
  readonly #rules: Rules;
  readonly #names: Names;

  constructor(rules: Rules, names: Names) {
    this.#rules = rules;
    this.#names = names;
  }

  /** How a resource is called in threads: its last segment, or the full name if a registered resource shares it. */
  short(ref: ResourceRef): string {
    const full = resourceText(ref);
    const last = full.slice(full.lastIndexOf('/') + 1);
    const same = this.#rules.registered().filter((r) => r !== full && r.endsWith(`/${last}`));
    return same.length ? full : last;
  }

  /** An object in a relation, in plain words. */
  object(id: string): string {
    if (id === ALL) return tr`all repositories`;
    if (id === BUSINESS) return tr`all business repositories`;
    if (id === DIRECT) return tr`direct mode`;
    if (id.startsWith('role:')) return tr`the ${id.slice(5)} role`;
    if (id.startsWith('user:')) return this.#names.of(id.slice(5));
    if (id.startsWith('job:')) return tr`the scheduled task "${this.#names.of(id)}"`;
    if (id.startsWith('bot:')) return tr`the bot "${this.#names.of(id)}"`;
    if (id.startsWith('group:')) return tr`the group ${this.#names.of(id.slice(6))}`;
    const name = id.slice(id.indexOf(':') + 1);
    return id.startsWith('res:') && !name.endsWith('/*') ? this.short(parseResource(name)) : name;
  }

  /** Where a record came from. */
  source(e: Edge): string {
    const ticket = e.ticket ? tr`, approval request ${e.ticket}` : '';
    return tr`granted by ${this.#names.of(e.by)} on ${date(e.at)}${ticket}${e.expiresAt ? tr`, valid until ${date(e.expiresAt)}` : ''}`;
  }

  #grant(e: Edge): string {
    const verb = e.object === ALL ? tr`admin` : e.relation === 'owner' ? tr`owner` : tr`write`;
    const people = e.subject.startsWith('role:')
      ? tr` (${
          this.#rules.rel
            .members(e.subject)
            .map((m) => this.object(m))
            .join(tr`, `) || tr`none`
        })`
      : '';
    const what = e.object === ALL ? '' : ` ${this.object(e.object)}`;
    return tr`${this.object(e.subject)}${people}: ${verb}${what}`;
  }

  /**
   * Who can write to this resource. Each long-term record has a revoke button; admin status can only be changed on the
   * machine.
   */
  why(ref: ResourceRef): Card {
    const objects = this.#rules.objects(ref) ?? [];
    const edges = this.#rules.rel.on(['writer', 'owner'], objects).filter((e) => !e.subject.startsWith('turn:'));
    const readers = this.#rules.rel.on(['reader'], objects);
    const thing = ref.system === TOOLS ? tr`Tool` : tr`Repository`;
    const revocable = edges.filter((e) => e.object !== ALL).slice(0, MAX_REVOKE);
    const name = resourceText(ref);
    return {
      id: `why:${name}`,
      tone: 'info',
      title: tr`Write access to ${this.short(ref)}`,
      lines: [
        ...clip(edges.map((e) => this.#grant(e))),
        ...(edges.length ? [] : [tr`No member has a long-term permission, and no admin has been set.`]),
      ],
      panels: [
        {
          title: tr`Where permissions come from`,
          lines: [
            tr`${thing}: ${name}`,
            ...clip(edges.map((e) => tr`${this.object(e.subject)}: ${this.source(e)}`)),
            tr`Groups that can read: ${readers.map((e) => this.#names.of(e.subject.slice(6))).join(tr`, `) || tr`none`}`,
          ],
          buttons: revocable.map((e) => ({
            label: tr`Revoke ${this.object(e.subject)}`,
            value: `revoke:${e.id}`,
            style: 'danger',
            confirm: tr`Admins only. ${this.object(e.subject)} will lose ${e.relation === 'owner' ? tr`the owner permission` : tr`the write permission`} on ${this.object(e.object)}, effective immediately.`,
          })),
        },
      ],
      buttons: [],
    };
  }

  /** What this group can read, and why. */
  scope(g: GroupKey): Card {
    const rules = this.#rules;
    if (isPrivate(g)) return this.#privateScope(g);
    const edges = rules.rel.find({ subject: group(g), relation: 'reader' });
    const lines = edges.map((e) => {
      const inside = e.object === BUSINESS ? clip(this.#business().map((r) => this.short(parseResource(r)))) : [];
      return `${this.object(e.object)}${inside.length ? tr`: ${inside.join(tr`, `)}` : ''}`;
    });
    const tools = this.#toolsOf(g);
    const web = rules.sensitive(g)
      ? tr`Public websites are limited to common development sites. This group can read sensitive repositories, so website access is restricted to prevent leaks, and no new notes are recorded.`
      : tr`Public websites (without any account)`;
    return {
      id: `scope:${g}`,
      tone: 'info',
      title: tr`What this group can read`,
      lines: [...lines, ...tools, web],
      panels: [
        {
          title: tr`Where permissions come from`,
          lines: edges.map((e) => tr`${this.object(e.object)}: ${this.source(e)}`),
        },
      ],
      buttons: [],
      note: tr`What can be read is the same for every member. To check write access, send "who can edit <repository>".`,
    };
  }

  /** Private chats have no grants of their own and are the same for everyone (D-69). */
  #privateScope(g: GroupKey): Card {
    const names = clip(this.#business().map((r) => this.short(parseResource(r))));
    return {
      id: `scope:${g}`,
      tone: 'info',
      title: tr`What private chats can read`,
      lines: [
        `${this.object(BUSINESS)}${names.length ? tr`: ${names.join(tr`, `)}` : ''}`,
        ...this.#toolsOf(g),
        tr`Public websites (without any account)`,
        tr`Sensitive repositories can only be read in the groups they are assigned to.`,
      ],
      panels: [],
      buttons: [],
      note: tr`To check write access, send "who can edit <repository>".`,
    };
  }

  #business = () => this.#rules.registered().filter((r) => this.#rules.isIn(`res:${r}`, BUSINESS));

  /**
   * Tools and repositories every group can use need no individual grants, so they get one line each, or none if there
   * are none.
   */
  #toolsOf(g: GroupKey): string[] {
    const refs = this.#rules.registered().filter((r) => this.#rules.isIn(`res:${r}`, OPEN));
    const usable = refs.filter((r) => this.#rules.groupCanRead(g, parseResource(r)));
    const tools = usable.filter((r) => r.startsWith(`${TOOLS}/`)).map((r) => r.slice(TOOLS.length + 1));
    const repos = usable.filter((r) => !r.startsWith(`${TOOLS}/`)).map((r) => this.short(parseResource(r)));
    return [
      ...(tools.length ? [tr`Tools: ${clip(tools).join(tr`, `)}`] : []),
      ...(repos.length ? [tr`Other repositories: ${clip(repos).join(tr`, `)}`] : []),
    ];
  }

  /**
   * Matches a name someone typed to a registered resource: the full name or its last segments. Only searches visible;
   * anything not visible is treated as missing.
   */
  match(text: string, visible: (ref: ResourceRef) => boolean): ResourceRef[] {
    const want = text.trim().toLowerCase();
    const full = parseResource(want);
    if (full.name && this.#rules.objects(full) && visible(full)) return [full];
    return this.#rules
      .registered()
      .filter((r) => !r.endsWith('/*') && r.endsWith(`/${want}`))
      .map(parseResource)
      .filter(visible);
  }
}
