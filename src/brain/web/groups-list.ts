// The groups the bot is in, whether it can be used there and why not: shared by the last step of the wizard and
// "Groups" in the admin console.
import { type FeishuGroup, feishuGroupLink } from '../../channels/index.ts';
import { tr } from '../../lang/index.ts';
import { AccessHistory } from '../../policy/index.ts';
import { botsOf, botTitle, GONE, otherOf } from './bots.ts';
import { type Act, grantsOf, hasSandboxed, settingsOf, type Web } from './context.ts';
import { officeOf } from './feishu-link.ts';
import type { Html } from './html.ts';
import { out, press, row, rows } from './ui.ts';

/** One bot in one group: in direct mode it need not be enabled, authorized people can use it. */
export interface Presence {
  id: string | undefined;
  title: string;
  direct: boolean;
  open: boolean;
}

export interface GroupLine extends FeishuGroup {
  bots: Presence[];
}

/** Which groups are enabled, and in which groups the bots other than the first are enabled separately (D-88). */
export function openedIn(w: Web): (group: string, bot: string | undefined) => boolean {
  const edges = new AccessHistory(w.state.db).current();
  const open = new Set(edges.filter((e) => e.relation === 'reader').map((e) => e.subject));
  const uses = new Set(edges.filter((e) => e.relation === 'uses').map((e) => `${e.subject} ${e.object}`));
  return (group, bot) => open.has(`group:${group}`) && (!bot || uses.has(`group:${group} bot:${bot}`));
}

/** The bots whose list of groups could not be read, and why. */
export interface Lost {
  id: string | undefined;
  why: string;
}

/**
 * The groups the bots are in, those of several bots merged, usable ones first. lost collects the bots that could not be
 * read; throws if none could be.
 */
export async function groupsOf(w: Web, lost: Lost[] = []): Promise<GroupLine[]> {
  const opened = openedIn(w);
  const found = await Promise.all(
    botsOf(w)
      .map(async (b) => ({ b, groups: await (officeOf(w, b.id)?.groups() ?? []) }))
      .map((p) => p.catch((e: Error) => e)),
  );
  const all = new Map<string, GroupLine>();
  for (const [i, f] of found.entries()) {
    if (f instanceof Error) {
      lost.push({ id: botsOf(w)[i]?.id, why: f.message });
      continue;
    }
    for (const g of f.groups) {
      const line = all.get(g.id) ?? { ...g, bots: [] };
      const direct = f.b.settings.direct !== undefined;
      const open = direct || opened(`feishu:${g.id}`, f.b.id);
      line.bots.push({ id: f.b.id, title: botTitle(w, f.b.id), direct, open });
      all.set(g.id, line);
    }
  }
  const first = found.find((f) => f instanceof Error);
  if (first && lost.length === found.length) throw first;
  const history = new AccessHistory(w.state.db);
  for (const g of all.values()) history.remember(`feishu:${g.id}`, g.name);
  const rank = (g: GroupLine) => (g.external ? 2 : g.bots.some((b) => b.open) ? 0 : 1);
  return [...all.values()].sort((x, y) => rank(x) - rank(y));
}

export const enter = (w: Web, group: string, text = tr`Open in Feishu`, kind = 'quiet mini') =>
  out(feishuGroupLink(group, settingsOf(w)?.feishu?.domain), text, `btn ${kind}`);

/** Without bot it is the first one. */
export const openButton = (group: string, bot?: string) =>
  press('group-open', tr`Enable`, { kind: 'mini', busy: tr`Enabling`, with: { group, ...(bot ? { bot } : {}) } });

/** The list in the wizard: one row for each bot in each group. */
export function groupRows(w: Web, groups: GroupLine[]): Html {
  const many = botsOf(w).length > 1;
  return rows(
    groups.flatMap((g) => {
      if (g.external)
        return [row({ lamp: 'wait', title: g.name, note: tr`External group; the bot does not respond there` })];
      return g.bots.map((b) => {
        const title = many ? tr`${g.name}, ${b.title}` : g.name;
        if (b.direct)
          return row({ lamp: 'ok', title, note: tr`Authorized members can use it here`, action: enter(w, g.id) });
        if (!b.open) return row({ lamp: 'warn', title, note: tr`Not enabled`, action: openButton(g.id, b.id) });
        return row({ lamp: 'ok', title, note: tr`Enabled; business repositories can be read`, action: enter(w, g.id) });
      });
    }),
  );
}

const key = (group: string) => {
  if (!/^oc_\w+$/.test(group)) throw new Error(tr`The group does not exist.`);
  return `feishu:${group}`;
};

/** Creates a group with threads, adds the first admin and enables it right away. */
export async function newGroup(w: Web, name: string): Promise<{ group?: string; bad?: string }> {
  const me = grantsOf(w)
    .admins()
    .find((a) => a.startsWith('feishu:'));
  const office = officeOf(w);
  if (!me || !office) return { bad: tr`Connect Feishu first.` };
  try {
    const group = await office.createGroup(name, me.slice('feishu:'.length));
    new AccessHistory(w.state.db).remember(key(group), name);
    if (hasSandboxed(w)) grantsOf(w).open(key(group));
    return { group };
  } catch (e) {
    return {
      bad: tr`The group could not be created. Create one in Feishu by hand and add the bot to it. Feishu returned: ${(e as Error).message}`,
    };
  }
}

/**
 * Gets a bot into these groups and enables them. It cannot join by itself, so another bot that is already there adds
 * it; where it is already in, it is just enabled.
 * In direct mode it need not be enabled, authorized people can use it. Returns the name of each group; bad is why it
 * did not work.
 */
export async function joinGroups(w: Web, id: string | undefined, groups: string[]) {
  const me = botsOf(w).find((b) => b.id === id);
  const app = me?.settings.feishu?.appId;
  const all = await groupsOf(w);
  const join = async (group: string, g: GroupLine | undefined) => {
    const other = g?.bots[0];
    if (!me || !app || !g || !other)
      throw new Error(tr`None of the bots is in this group. Add it in the group settings in Feishu.`);
    if (g.external) throw new Error(tr`External group; the bot does not respond there.`);
    if (!g.bots.some((b) => b.id === id)) await officeOf(w, other.id)?.invite(group, app);
    if (me.settings.direct) return;
    if (id) grantsOf(w).useBot(key(group), id, true);
    else grantsOf(w).open(key(group));
  };
  const done: { name: string; bad?: string }[] = [];
  // One after the other: the platform reports a conflict when adding at the same time.
  for (const group of groups) {
    const g = all.find((x) => x.id === group);
    const bad = await join(group, g).then(
      () => undefined,
      (e: Error) => e.message,
    );
    done.push({ name: g?.name ?? group, ...(bad === undefined ? {} : { bad }) });
  }
  return done;
}

/** How joining went, in one or two sentences. */
export function joinedNote(w: Web, id: string | undefined, done: { name: string; bad?: string }[]) {
  const direct = botsOf(w).find((b) => b.id === id)?.settings.direct;
  const ok = done.filter((x) => x.bad === undefined).map((x) => tr`"${x.name}"`);
  const bad = done.filter((x) => x.bad !== undefined).map((x) => tr`Could not join "${x.name}": ${x.bad}`);
  return {
    ...(ok.length
      ? {
          good: tr`Joined ${ok.join(tr`, `)}${direct ? tr`; authorized members can use it there` : tr` and enabled it there`}.`,
        }
      : {}),
    ...(bad.length ? { bad: bad.join('\n') } : {}),
  };
}

export const groupActs: Record<string, Act> = {
  'group-open': (w, f) => {
    const [group, bot] = [key(f.get('group')), f.get('bot')];
    if (bot && !otherOf(w, bot)) return GONE;
    if (bot) grantsOf(w).useBot(group, bot, true);
    else grantsOf(w).open(group);
    return { good: tr`The group is enabled, effective immediately. Waiting tasks continue.` };
  },
  'group-join': async (w, f) => {
    const id = f.get('bot') || undefined;
    if (id && !otherOf(w, id)) return GONE;
    return joinedNote(w, id, await joinGroups(w, id, [f.get('group')]));
  },
  'group-close': (w, f) => {
    const [group, bot] = [key(f.get('group')), f.get('bot')];
    if (bot) {
      grantsOf(w).useBot(group, bot, false);
      return { good: tr`The bot "${botTitle(w, bot)}" is disabled in this group, effective immediately.` };
    }
    const id = `group:${group}`;
    const access = new AccessHistory(w.state.db);
    for (const e of access.current().filter((x) => ['reader', 'uses'].includes(x.relation) && x.subject === id))
      grantsOf(w).drop(e.id);
    return { good: tr`The group is disabled, effective immediately.` };
  },
  'group-new': async (w, f) => {
    const name = f.get('name') || 'Team Harness';
    const { bad } = await newGroup(w, name);
    return bad ? { bad } : { good: tr`The group "${name}" was created and enabled, and you are in it.` };
  },
};
