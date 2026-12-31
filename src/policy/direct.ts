// Permissions for direct-mode bots (D-63): the agent can do anything the login user running the service can do, so only
// the person matters, and only people on the list may use it.
// Connected systems and tools (D-86): what can be read can be written, without approval requests; sensitive ones and
// those limited to certain groups still go only to those groups.
// Allowed are admins and people authorized individually. An admin authorizes by clicking a private card or on the
// machine; admins themselves can only be changed on the machine (INV-12).
// Groups with people from outside the company are still not answered (INV-04).
import type {
  AccessDesk,
  Authorizer,
  GroupKey,
  Identity,
  IdentityKey,
  PressResult,
  ResourceRef,
  SpaceInfo,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { usedCard, useNotice } from './cards.ts';
import { claim } from './claim.ts';
import type { AccessOptions } from './desk.ts';
import { Jobs } from './jobs.ts';
import { Relations } from './relations.ts';
import { DIRECT, identityKey, Names, Rules, resourceText, user } from './rules.ts';

const NO_SCOPE = tr`This is direct mode, which does not support permissions per repository. Authorized members can use it, and the agent can do anything the logged-in user of this machine is allowed to do.`;

const UNSURE_GROUP = tr`Cannot confirm whether this group has external members, so it is not served for now. Try again later or contact an admin.`;
const EXTERNAL_GROUP = tr`This group has external members and cannot be used. Ask in an internal group.`;

export function createDirectDesk({ db }: Pick<AccessOptions, 'db'>): AccessDesk & Authorizer {
  const rules = new Rules(new Relations(db));
  const names = new Names(db);
  /** Which group each running turn belongs to. These turns all stop when the service exits, so this is not stored. */
  const hosts = new Map<number, GroupKey>();
  const canRead = (g: GroupKey, ref: ResourceRef) => rules.whyDirect(g, ref) !== undefined;
  const grounds: Authorizer['grounds'] = ({ turnId }, ref) => {
    const host = hosts.get(turnId);
    const e = host && rules.whyDirect(host, ref);
    return e ? { by: e.by } : undefined;
  };
  /**
   * What to say when someone may not use it. Questions in a group come with notice, which messages the admins
   * privately; if no admin can be reached, it points to whoever deployed the service.
   */
  const refused = (who: Identity) => {
    const key = identityKey(who);
    const admins = rules.admins().filter((a) => a.startsWith(`${who.channel}:`));
    const only = tr`Only authorized members can use this, and ${who.name} is not authorized yet.`;
    if (!admins.length) {
      return {
        ok: false,
        reason: tr`${only} Ask whoever deployed the service to authorize you in the admin console or run team-harness admin add ${key}`,
      } as const;
    }
    const known = admins.flatMap((a) => names.known(a) ?? []);
    const reason = tr`${only} Ask an admin${known.length ? tr` (${known.slice(0, 3).join(tr`, `)})` : ''} to authorize you under Members in the admin console.`;
    return { ok: false, reason, notice: useNotice(who.name, key, admins, known) } as const;
  };
  const allow = (card: string, button: string, by: Identity): PressResult => {
    const admin = identityKey(by);
    names.remember(admin, by.name);
    if (!card.startsWith('use:') || button !== 'allow') return { ok: false, text: tr`This card is no longer valid` };
    if (!rules.isAdmin(admin)) return { ok: false, text: tr`Not applied: only admins can authorize` };
    const who: IdentityKey = card.slice('use:'.length);
    if (rules.mayUse(who)) return { ok: false, text: tr`This member is already authorized` };
    rules.rel.add({ subject: user(who), relation: 'member', object: DIRECT }, { by: admin });
    return { ok: true, text: tr`Authorized`, card: usedCard(card, by.name, names.of(who)), opened: who };
  };
  const jobs = new Jobs(rules, names);
  return {
    jobs: {
      // What can be read can be written, without approval (D-103).
      needs: ({ group, refs }) =>
        refs.map((ref) => ({ ref, state: canRead(group, ref) ? ('have' as const) : ('unreadable' as const) })),
      grant: jobs.grant,
      revoke: jobs.revoke,
      caution: () =>
        tr`This bot runs in direct mode: there is no sandbox, and it can do anything the login user of this machine can do.`,
      admins: jobs.admins,
    },
    room(group, space: SpaceInfo | undefined, who: Identity) {
      if (!space) return { ok: false, reason: UNSURE_GROUP };
      names.remember(group, space.name);
      if (space.external) return { ok: false, reason: EXTERNAL_GROUP };
      names.remember(identityKey(who), who.name);
      return rules.mayUse(identityKey(who)) ? { ok: true } : refused(who);
    },
    async privateRoom(chat, who) {
      names.remember(chat, tr`Private chat with ${who.name}`);
      if (rules.mayUse(identityKey(who))) return { ok: true };
      const { ok, reason } = refused(who);
      return { ok, reason };
    },
    beginTurn({ commander, group, turnId }) {
      names.remember(identityKey(commander), commander.name);
      hosts.set(turnId, group);
      return [];
    },
    endTurn: (turnId) => void hosts.delete(turnId),
    registered: (ref) => rules.objects(ref) !== undefined,
    grounds,
    authorize(req) {
      if (req.need.kind === 'web') return { decision: 'allow' };
      const why = grounds(req, req.need.ref, req.need.access);
      return why
        ? { decision: 'allow', grounds: why }
        : {
            decision: 'deny',
            reason: tr`This group is not allowed to use ${resourceText(req.need.ref)}. Contact an admin.`,
          };
    },
    rejections: () => [],
    placeOf: (g) => names.place(g),
    nameOf: (ref) => ref.name,
    press: allow,
    query: (text) => (/^\/(scope|why)(\s|$)/i.test(text.trim()) ? NO_SCOPE : undefined),
    readable: (g) => rules.only((ref) => canRead(g, ref)),
    claim: (group, by, ref) => claim(rules, group, by, ref),
    canRead,
    sensitive: (g) => rules.sensitive(g),
    exclusive: (g) => rules.exclusive(g),
    // In direct mode only the person matters; groups are not enabled one by one.
    host: () => false,
  };
}
