// Finding out why: why a member cannot use it, or cannot change a repository. Goes from the service all the way to the
// repository, and each item that fails can be handled in its row.
// The answer comes straight from the relations and records, the same ones the access rules (src/policy) use; nothing is
// stored separately here.
import { LOCAL } from '../../../config/index.ts';
import { plural, sentences, tr } from '../../../lang/index.ts';
import type { Edge } from '../../../policy/index.ts';
import { type PastTurn, whyNot } from '../../../session/index.ts';
import { botsOf, botTitle, stateOf } from '../bots.ts';
import type { Screen, View, Web } from '../context.ts';
import {
  FIRST,
  grantsOn,
  historyOf,
  isGroup,
  keyOf,
  type Member,
  membersOf,
  type Resource,
  resourcesOf,
  turnsOf,
} from '../data.ts';
import { groupsOf, openButton, openedIn } from '../groups-list.ts';
import { type Html, html, trHtml, when } from '../html.ts';
import { systemsOf } from '../repos.ts';
import { alert, press, row, rows } from '../ui.ts';
import { card, empty, filters, Names, pickOne, toTurn } from './parts.ts';
import { lockedOut } from './troubles.ts';

/** One check. ok: passed; ask: usable, but it needs an approval or cannot be confirmed here; no: failed. */
interface Finding {
  how: 'ok' | 'ask' | 'no';
  title: string;
  note?: string;
  action?: Html;
}

interface Asked {
  m: Member;
  /** Which bot; the first one has no number. */
  bot: string | undefined;
  direct: boolean;
  /** The key of the group; empty for a private chat. */
  group: string;
  /** The group has external members: the bot does not respond there, even if it is enabled. */
  external: boolean;
  repo: Resource | undefined;
}

const go = (href: string, text: string) => html`<a class="btn quiet mini" href="${href}">${text}</a>`;
const toPerson = (m: Member) => `people/${encodeURIComponent(m.key)}`;

function botWorks(w: Web, turns: PastTurn[], { bot }: Asked): Finding {
  const name = tr`The bot "${botTitle(w, bot)}"`;
  const page = `bots/${bot ?? FIRST}`;
  const locked = lockedOut(w, turns).find((x) => x.bot === bot);
  if (locked)
    return {
      how: 'no',
      title: tr`${name} cannot reach its model`,
      note: tr`${locked.said}.`,
      action: go(page, tr`View`),
    };
  const state = stateOf(w, bot);
  if (state === 'on') return { how: 'ok', title: tr`${name} works normally` };
  const why = {
    off: [tr`The service is not running`, tr`None of the bots can respond.`, go('status', tr`Start the service`)],
    pending: [tr`is not enabled yet`, tr`It was just added and the service does not use it yet.`, go(page, tr`View`)],
    lost: [tr`is not connected to Feishu`, tr`It receives no messages.`, go(page, tr`View`)],
    stopped: [
      tr`has its model requests disabled`,
      tr`The network line has a problem.`,
      go('guide/line', tr`View the line`),
    ],
  } satisfies Record<Exclude<typeof state, 'on'>, [string, string, Html]>;
  const [title, note, action] = why[state];
  return { how: 'no', title: state === 'off' ? title : sentences(name, title), note, action };
}

function mayUse({ m, direct }: Asked): Finding | undefined {
  if (!direct) return undefined;
  if (m.admin) return { how: 'ok', title: tr`${m.name} is an admin and can use it` };
  if (m.user) return { how: 'ok', title: tr`${m.name} is authorized` };
  const action = press('user', tr`Authorize`, { kind: 'mini', with: { who: m.key, on: '1' } });
  const note = tr`Bots in direct mode have no sandbox and no approvals, so only admins and separately authorized members can use them.`;
  return { how: 'no', title: tr`${m.name} is not authorized yet`, note, action };
}

function placeWorks(w: Web, names: Names, { bot, group, external, direct }: Asked): Finding {
  if (external) {
    const note = tr`The bot does not respond in groups with external members. Use it in an internal group.`;
    return { how: 'no', title: tr`"${names.of(group)}" is an external group`, note };
  }
  if (direct)
    return {
      how: 'ok',
      title: group ? tr`Bots in direct mode need no enabled group` : tr`It can be used in a private chat`,
    };
  if (!group) {
    const note = tr`Only members of at least one enabled group can use a private chat with the bot. Feishu confirms at the time of use whether someone is in a group.`;
    return {
      how: 'ask',
      title: tr`Private chats are only for members of enabled groups`,
      note,
      action: go('groups', tr`View the groups`),
    };
  }
  const name = tr`The group "${names.of(group)}"`;
  if (openedIn(w)(group, bot)) return { how: 'ok', title: tr`${name} is enabled` };
  const action = openButton(group.replace(/^feishu:/, ''), bot);
  return {
    how: 'no',
    title: tr`${name} is not enabled yet`,
    note: tr`Once it is enabled, waiting tasks continue.`,
    action,
  };
}

const covers = (e: Edge, m: Member) => e.subject === `user:${m.key}` || m.roles.some((r) => e.subject === `role:${r}`);

function reads(w: Web, names: Names, { group, repo }: Asked): Finding | undefined {
  if (!repo) return undefined;
  if (repo.system !== LOCAL && systemsOf(w).find((s) => s.name === repo.system)?.off) {
    const action = go(`systems/${repo.system}`, tr`View`);
    return {
      how: 'no',
      title: tr`${repo.system} is disabled`,
      note: tr`None of its repositories can be read or written.`,
      action,
    };
  }
  if (!repo.sensitive) return { how: 'ok', title: tr`${repo.name} can be read` };
  const page = go(`repos/${encodeURIComponent(repo.id)}`, tr`Grant access`);
  if (!group)
    return {
      how: 'no',
      title: tr`${repo.name} cannot be read in a private chat`,
      note: tr`Sensitive repositories can only be read by the groups named.`,
      action: page,
    };
  if (grantsOn(w, repo).some((e) => e.relation === 'reader' && e.subject === `group:${group}`))
    return { how: 'ok', title: tr`The group "${names.of(group)}" can read ${repo.name}` };
  const note = tr`Sensitive repositories can only be read by the groups named, whoever asks.`;
  return { how: 'no', title: tr`The group "${names.of(group)}" cannot read ${repo.name}`, note, action: page };
}

function writes(w: Web, names: Names, { m, direct, repo }: Asked): Finding | undefined {
  if (!repo) return undefined;
  if (direct) return { how: 'ok', title: tr`Writing is possible`, note: tr`Bots in direct mode have no approvals.` };
  if (m.admin) return { how: 'ok', title: tr`Writing is possible`, note: tr`${m.name} is an admin.` };
  const edges = grantsOn(w, repo).filter((e) => e.relation === 'writer' || e.relation === 'owner');
  if (edges.some((e) => covers(e, m))) return { how: 'ok', title: tr`${m.name} may write to ${repo.name}` };
  const owners = [...new Set(edges.filter((e) => e.relation === 'owner').map((e) => e.subject))];
  const who = owners.map((s) =>
    s.startsWith('role:') ? tr`the ${s.slice(5)} role` : names.of(s.slice('user:'.length)),
  );
  const note = tr`When writing, the bot asks ${who.length ? tr`the owner ${who.join(tr`, `)}` : tr`an admin`} for an approval and continues automatically once it is given.`;
  return {
    how: 'ask',
    title: tr`${m.name} needs an approval to write to ${repo.name}`,
    note,
    action: go(toPerson(m), tr`Grant access`),
  };
}

const FAILED = ['failed', 'rejected', 'interrupted'];

function lastOf(turns: PastTurn[], { m, bot, group }: Asked): PastTurn | undefined {
  return turns.find(
    (t) => keyOf(t.commander) === m.key && t.bot === bot && (group ? t.group === group : !isGroup(t.group)),
  );
}

function last(w: Web, mine: PastTurn | undefined, { m }: Asked): Html {
  if (!mine)
    return empty(
      tr`No task found`,
      tr`The bot has received no message from ${m.name} here. Make sure the right bot was mentioned.`,
    );
  const held = mine.status === 'held';
  const said = held ? mine.error : whyNot(w.state.db, [mine]).get(mine.id);
  const bad = FAILED.includes(mine.status);
  const title = bad
    ? tr`The last task was not completed`
    : held
      ? tr`The last task is waiting to be handled`
      : tr`The last task was accepted`;
  const note = html`${when(mine.createdAt)}${said && tr`, ${said}`}`;
  const action = go(toTurn(mine), tr`View the task`);
  return rows([row({ lamp: bad ? 'bad' : held ? 'warn' : 'ok', title, note, action })]);
}

const LAMP = { ok: 'ok', ask: 'warn', no: 'bad' } as const;

function answer(w: Web, turns: PastTurn[], names: Names, a: Asked): Html {
  const list = [
    botWorks(w, turns, a),
    mayUse(a),
    placeWorks(w, names, a),
    reads(w, names, a),
    writes(w, names, a),
  ].filter((f) => f !== undefined);
  const mine = lastOf(turns, a);
  // With all access right the task may still fail: do not just say it can be used.
  const failed = mine && FAILED.includes(mine.status) && tr`the last task was not completed; see below for the reason.`;
  const no = list.filter((f) => f.how === 'no');
  const ask = list.filter((f) => f.how === 'ask');
  const said = no.length
    ? alert(
        'bad',
        trHtml`<b>It cannot be used: ${no[0]?.title}.</b> ${no.length > 1 && tr`${no.length - 1} more ${plural(no.length - 1, 'check')} failed.`}`,
      )
    : ask.length
      ? alert('warn', trHtml`<b>It can be used, but note: ${ask[0]?.title}.</b> ${failed}`)
      : failed
        ? alert('warn', html`<b>${trHtml`All checks passed, but ${failed}`}</b>`)
        : alert('ok', html`<b>${tr`All checks passed; it can be used.`}</b>`);
  return html`${said}${card(tr`Results`, rows(list.map(({ how, ...f }) => row({ lamp: LAMP[how], ...f }))))}
${card(tr`The last task`, last(w, mine, a))}`;
}

/**
 * Only Feishu knows whether a group is external. If that cannot be read, it counts as internal, and the other checks
 * still work.
 */
const isExternal = (w: Web, group: string): Promise<boolean> =>
  groupsOf(w).then(
    (l) => l.some((g) => g.external && `feishu:${g.id}` === group),
    () => false,
  );

export const whyPage: View = async (w, { q }): Promise<Screen> => {
  const turns = turnsOf(w);
  const names = new Names(w, turns);
  const members = membersOf(w, turns);
  const bots = botsOf(w);
  const repos = resourcesOf(w).filter((r) => !r.id.endsWith('/*'));
  const get = (k: string) => q.get(k)?.trim() ?? '';
  const m = members.find((x) => x.key === get('who'));
  const b = bots.find((x) => (x.id ?? FIRST) === get('bot')) ?? bots[0];
  const known = new Set(
    [
      ...turns.map((t) => t.group),
      ...historyOf(w)
        .known()
        .map((k) => k.key),
    ].filter(isGroup),
  );
  const group = known.has(get('group')) ? get('group') : '';
  const asked: Asked | undefined = m && {
    ...{ m, group, bot: b?.id, direct: b?.settings.direct !== undefined },
    external: group.startsWith('feishu:') && (await isExternal(w, group)),
    repo: repos.find((r) => r.id === get('repo')),
  };
  return {
    title: tr`Find out why`,
    lead: tr`When a member cannot use the bot or cannot change a repository, find out the reason here and handle it.`,
    at: 'why',
    body: html`${filters(
      'why',
      pickOne(
        'who',
        tr`Choose a member`,
        members.map((x) => [x.key, x.name]),
        m?.key ?? '',
      ),
      pickOne(
        'group',
        tr`in a private chat`,
        [...known].map((g): [string, string] => [g, tr`in the group "${names.of(g)}"`]),
        group,
      ),
      bots.length > 1 &&
        pickOne(
          'bot',
          tr`First bot`,
          bots.map((x) => [x.id ?? FIRST, botTitle(w, x.id)]),
          b?.id ?? FIRST,
        ),
      repos.length > 0 &&
        pickOne(
          'repo',
          tr`no repository involved`,
          repos.map((r) => [r.id, r.id]),
          asked?.repo?.id ?? '',
        ),
    )}${asked ? answer(w, turns, names, asked) : card(tr`Result`, empty(tr`The result is shown once you choose a member`, tr`It checks the service, the bot, the authorization, the group and the repository one after the other.`))}`,
  };
};
