// Members: admins, repositories they can write to, recent use. The detail page grants and withdraws access.

import { plural, tr } from '../../../lang/index.ts';
import type { Edge } from '../../../policy/index.ts';
import {
  type Act,
  grantsOf,
  hasDirect,
  hasSandboxed,
  type Part,
  type Reply,
  type Screen,
  type View,
  type Web,
} from '../context.ts';
import {
  activity,
  countOf,
  DAY,
  historyOf,
  keyOf,
  type Member,
  membersOf,
  resourcesOf,
  turnsOf,
  useOf,
} from '../data.ts';
import { officeOf } from '../feishu-link.ts';
import { type GroupLine, groupsOf, type Lost } from '../groups-list.ts';
import { type Part as Content, day, type Html, html, stamp, table, trHtml, when } from '../html.ts';
import { alert, button, careful, face, field, form, press, select } from '../ui.ts';
import { computersCard } from './computers.ts';
import { block, card, chip, empty, findIn, Names, pad, stats, tag, whyLink } from './parts.ts';
import { turnTable } from './turns.ts';

/**
 * Which of the two kinds of bots there are: those in direct mode are only for authorized people, those in the sandbox
 * give write access by repository, and both can exist (D-88).
 */
interface Kinds {
  direct: boolean;
  boxed: boolean;
}
const kindsOf = (w: Web): Kinds => ({ direct: hasDirect(w), boxed: hasSandboxed(w) });
/** With both, makes clear which one is authorized. */
const USER = ({ boxed }: Kinds) => (boxed ? tr`Can use direct mode` : tr`Authorized`);

const canDo = (m: Member, k: Kinds): Content => {
  if (!k.boxed && !m.admin)
    return m.user ? tag(tr`Authorized`, 'good') : html`<span class="soft">${tr`Not authorized`}</span>`;
  return html`${m.admin && tag(tr`Admin`, 'good')} ${k.direct && m.user && !m.admin && tag(USER(k), 'good')} ${m.roles.map((r) => html`${tag(r)} `)}${!m.admin && !m.roles.length && !(k.direct && m.user) && html`<span class="soft">${tr`Member`}</span>`}`;
};

/** The present list and the numbers. */
function roster(w: Web): Html {
  const use = useOf(w);
  const k = kindsOf(w);
  const members = membersOf(w, use);
  const used = activity(use, (u) => u.person);
  const lines = members.map((m) => {
    const a = used.get(m.key);
    return [
      html`<div class="who">${face(m.name, 's')}<a class="keep" title="${m.key}" href="people/${encodeURIComponent(m.key)}">${m.name}</a></div>`,
      canDo(m, k),
      ...(!k.boxed
        ? []
        : [
            m.admin
              ? tr`All`
              : m.grants.length
                ? tr`Granted: ${m.grants.length}`
                : html`<span class="soft">${tr`Needs approval`}</span>`,
          ]),
      a?.count ?? 0,
      stamp(a?.last),
    ];
  });
  return html`${stats([
    { label: tr`Admins`, value: members.filter((m) => m.admin).length },
    ...(k.direct
      ? [
          {
            label: k.boxed ? tr`Members who can use direct mode` : tr`Authorized members`,
            value: members.filter((m) => m.user && !m.admin).length,
          },
        ]
      : []),
    { label: tr`Active in the last 30 days`, value: [...used.values()].filter((a) => a.count).length },
    { label: tr`All members`, value: members.length },
  ])}${block(table([tr`Member`, tr`Role`, ...(k.boxed ? [tr`Repositories they can write to`] : []), tr`#Tasks in 30 days`, tr`Last used`], lines, empty(tr`No members yet`, tr`Members of the groups the bots are in are shown here.`)))}`;
}

export const peoplePage: View = (w): Screen => ({
  title: tr`Members`,
  lead: !kindsOf(w).boxed
    ? tr`Manage the members who can use the bots.`
    : tr`Manage the roles and write access of members. Members without write access can ask for an approval in a task.`,
  at: 'people',
  actions: whyLink(),
  body: html`${findIn(tr`Search members`)}${officeOf(w) ? html`<div data-load="part/people-list">${roster(w)}</div>` : roster(w)}`,
});

/**
 * Reads from Feishu who is in the groups of the bots and records their names, so that access can be granted by name.
 * Returns why something could not be read.
 */
async function sync(w: Web): Promise<string | undefined> {
  const history = historyOf(w);
  const lost: Lost[] = [];
  try {
    const groups = (await groupsOf(w, lost)).filter((g) => !g.external);
    const read = async (g: GroupLine) => (await officeOf(w, g.bots[0]?.id)?.members(g.id)) ?? [];
    for (const got of await Promise.allSettled(groups.map(read))) {
      if (got.status === 'rejected') lost.push({ id: undefined, why: got.reason.message });
      else for (const p of got.value) history.remember(keyOf(p), p.name);
    }
  } catch (e) {
    return (e as Error).message;
  }
  return lost[0]?.why;
}

/** The page first shows the present list and replaces it once synced. */
export const peopleList: Part = async (w) => {
  const bad = await sync(w);
  return html`${bad !== undefined && alert('warn', tr`Some members could not be synced from Feishu: ${bad}. The list below includes those synced earlier.`)}${roster(w)}`;
};

const VERB: Partial<Record<Edge['relation'], string>> = {
  writer: tr`Write`,
  owner: tr`Owner`,
  member: tr`Member`,
  reader: tr`Read`,
};

/** Permissions one by one, each can be withdrawn. */
export function edgeTable(names: Names, edges: Edge[], show: 'subject' | 'object'): Html {
  return table(
    [show === 'subject' ? tr`Granted to` : tr`Scope`, tr`Access`, tr`Valid until`, tr`Granted by`, ''],
    edges.map((e) => [
      names.thing(e[show]),
      html`${VERB[e.relation] ?? e.relation}${show === 'subject' && e.object.endsWith('/*') && html` ${tag(tr`whole group`)}`}${show === 'subject' && e.object === 'set:business' && html` ${tag(tr`all business repositories`)}`}`,
      e.expiresAt && e.expiresAt < Date.now() + 9999 * DAY ? day(e.expiresAt) : tr`no limit`,
      html`${names.link(e.by)}<div class="soft small">${when(e.at)}${e.ticket && html` ${trHtml` · Approval request <code>${e.ticket}</code>`}`}</div>`,
      careful(
        tr`Revoke`,
        tr`It is withdrawn at once.`,
        press('edge-drop', tr`Revoke`, { kind: 'no mini', with: { id: String(e.id) } }),
      ),
    ]),
    show === 'object'
      ? empty(tr`No separate access granted`, tr`Writing needs an approval.`)
      : empty(tr`Nothing granted separately`),
  );
}

/**
 * The number of days written when "Long-term" is chosen on the web page: access granted to a person always has an
 * expiry date underneath.
 */
const FOREVER = 36500;
const HOW_LONG: [string, string][] = [
  ['90', tr`90 days`],
  ['30', tr`30 days`],
  ['7', tr`7 days`],
  [String(FOREVER), tr`Long-term`],
];
const VERBS: [string, string][] = [
  ['write', tr`Write`],
  ['own', tr`Owner: can write and approve requests of others`],
];
/** As written in the command too (access grant). */
const BUSINESS = 'business';

/**
 * Grants access: if the person or repository is given, that choice is not shown. what is one, or several to choose
 * from; without it, chosen from all repositories. If several can be chosen, lists what will be granted before saving.
 */
export function grantForm(w: Web, fixed: { who?: string; what?: string | string[] }): Html {
  const one = typeof fixed.what === 'string' ? fixed.what : undefined;
  const all = resourcesOf(w).filter((r) => !Array.isArray(fixed.what) || fixed.what.includes(r.id));
  if (!all.length && !fixed.what)
    return html`<p class="soft">${trHtml`No repositories are connected, so no access can be granted. <a href="guide/code">Connect repositories</a>`}</p>`;
  const people = membersOf(w)
    .filter((m) => !m.admin)
    .map((m): [string, string] => [m.key, m.name]);
  const roles = [
    ...new Set(
      historyOf(w)
        .current()
        .flatMap((e) => (e.object.startsWith('role:') ? [e.object] : [])),
    ),
  ];
  const hidden = (name: string, v: string) => html`<input type="hidden" name="${name}" value="${v}">`;
  const pick = (id: string, name: Content) =>
    html`<li><label class="tick"><input type="checkbox" name="what" value="${id}"><span>${name}</span></label></li>`;
  const list = html`${all.length > 8 && html`<input type="search" data-filter=".grants li" placeholder="${tr`Search`}" aria-label="${tr`Search`}">`}
<ul class="list short grants">${!fixed.what && pick(BUSINESS, tr`all business repositories`)}${all.map((r) => pick(r.id, html`${r.id.replace(/^tools\//, '')}${r.sensitive && !fixed.what && html` ${tag(tr`Sensitive`, 'warn')}`}`))}</ul>`;
  return form(
    'grant',
    tr`Granting`,
    html`${one === undefined ? list : hidden('what', one)}<div class="line">${fixed.who ? hidden('who', fixed.who) : select('who', tr`Granted to`, [...people, ...roles.map((r): [string, string] => [r, tr`the role ${r.slice(5)}`])])}
${select('verb', tr`Access`, VERBS)}${select('days', tr`Valid for`, HOW_LONG)}${button(tr`Grant access`)}</div>${one === undefined && html`<div data-preview="part/grant-preview" aria-live="polite"></div>`}`,
  );
}

/** Lists what will be granted before saving; asks again when the selection changes. */
export const grantPreview: Part = (w, { q }) => {
  const picked = q.getAll('what');
  if (!picked.length) return html``;
  const secret = new Set(resourcesOf(w).flatMap((r) => (r.sensitive && r.system !== 'tools' ? [r.id] : [])));
  const verb = q.get('verb') === 'own' ? tr`owner` : tr`write`;
  const lasts = HOW_LONG.find(([v]) => v === q.get('days'))?.[1] ?? '';
  const names = picked.map((id) =>
    id === BUSINESS
      ? tr`all business repositories`
      : `${id.replace(/^tools\//, '')}${secret.has(id) ? tr` (sensitive)` : ''}`,
  );
  return html`<p class="small">${trHtml`Grants ${verb} access for ${picked.length} ${plural(picked.length, 'item')}, valid:${/^\d/.test(lasts) ? ' ' : ''} ${lasts}: ${names.join(tr`, `)}`}</p>`;
};

/** Authorizes someone to use bots in direct mode, or withdraws it. */
function useButton(m: Member, { boxed }: Kinds): Html {
  const who = { who: m.key };
  const it = boxed ? tr`the bots in direct mode` : tr`the bots`;
  return m.user
    ? careful(
        tr`Withdraw the authorization`,
        tr`Afterwards this member gets no more answers from ${it}.`,
        press('user', tr`OK`, { kind: 'no mini', with: who }),
      )
    : press('user', boxed ? tr`Authorize for direct mode` : tr`Authorize`, {
        kind: boxed ? 'quiet' : '',
        with: { ...who, on: '1' },
      });
}

/**
 * In direct mode, being allowed to use it and being an admin are two things: authorized people cannot authorize others
 * or change settings.
 */
function roleCard(m: Member, k: Kinds): Html {
  const who = { who: m.key };
  const stop = k.boxed
    ? tr`They can no longer approve requests or enable groups. Access granted separately is kept.`
    : tr`They get no more notices and can no longer authorize others in Feishu. Unless authorized separately, they get no more answers from the bots.`;
  const admin = m.admin
    ? careful(tr`Remove as admin`, stop, press('admin', tr`OK`, { kind: 'no mini', with: who }))
    : press('admin', tr`Make admin`, { kind: k.direct && m.user ? 'quiet mini' : 'quiet', with: { ...who, on: '1' } });
  const state = m.admin
    ? chip('ok', tr`Admin`)
    : k.direct && m.user
      ? chip('ok', USER(k))
      : chip('off', k.boxed ? tr`Ordinary member` : tr`Not authorized`);
  const risk = tr`${k.boxed ? tr`Bots in direct mode have` : tr`Direct mode has`} no sandbox and no approvals. Authorized members can have the agent do anything the current operating system user is allowed to do`;
  const lead = !k.boxed
    ? tr`${risk}; admins also get notices and can authorize other members in Feishu.`
    : tr`Admins can approve all requests, enable groups and change connected systems. ${k.direct ? tr`${risk}; admins need no separate authorization.` : ''}`;
  return card(
    tr`Role`,
    pad(
      html`<div class="who"><div>${state}<div class="soft small">${lead}</div></div><div class="r">${k.direct && !m.admin && useButton(m, k)} ${admin}</div></div>`,
    ),
  );
}

export const personPage: View = (w, { rest = '' }): Screen | undefined => {
  const use = useOf(w);
  const m = membersOf(w, use).find((x) => x.key === rest);
  if (!m) return undefined;
  const names = new Names(w, use);
  const k = kindsOf(w);
  const total = countOf(w, { person: m.key });
  const edges = historyOf(w)
    .current()
    .filter((e) => e.subject === `user:${m.key}` && !['set:all', 'set:direct'].includes(e.object));
  return {
    title: m.name,
    at: 'people',
    up: ['people', tr`Members`],
    lead: html`<code>${m.key}</code>`,
    actions: whyLink(m.key),
    body: html`${roleCard(m, k)}
${k.boxed && card(tr`Access`, html`${m.admin ? empty(tr`Admins can write to all repositories and tools`) : edgeTable(names, edges, 'object')}${!m.admin && pad(grantForm(w, { who: m.key }))}`)}
${k.boxed && !m.admin && card(tr`Roles`, pad(html`<p class="soft">${tr`Access granted to a role applies to all its members.`}</p>`, form('role-join', tr`Adding`, html`<div class="line"><input type="hidden" name="who" value="${m.key}">${field('role', tr`Name of the role`, { placeholder: 'backend', required: true })}${button(tr`Add to the role`, 'quiet')}</div>`)))}
${computersCard(w, m)}
${card(tr`Recent tasks`, turnTable(w, turnsOf(w, { person: m.key, limit: 20 }), names, 'person'), total > 20 && html`<a href="sessions?person=${encodeURIComponent(m.key)}">${trHtml`View all ${total}`}</a>`)}`,
  };
};

const said = (text: string): Reply => ({ good: tr`${text}. Effective immediately; the admins were notified.` });

export const peopleActs: Record<string, Act> = {
  admin: (w, f) => {
    const [who, on] = [f.get('who'), f.get('on') === '1'];
    const grants = grantsOf(w);
    if (!on && grants.admins().length < 2)
      return { bad: tr`There has to be at least one admin. Name another one first.` };
    grants.setAdmin(who, on);
    return said(on ? tr`Granted` : tr`Canceled`);
  },
  user: (w, f) => {
    const on = f.get('on') === '1';
    grantsOf(w).setUser(f.get('who'), on);
    return said(on ? tr`Authorized` : tr`Canceled`);
  },
  grant: (w, f) => {
    const [grants, what] = [grantsOf(w), f.all('what')];
    if (!what.length) return { bad: tr`Choose at least one item.` };
    const verb = f.get('verb') === 'own' ? 'own' : 'write';
    const done = what.map((x) => grants.grant(f.get('who'), verb, x, Number(f.get('days')) || undefined));
    if (done.length === 1) return said(done[0] as string);
    return said(tr`Granted ${done.length}: ${done.map((x) => x.replace(/^(?:已授予：|Granted: )/, '')).join(tr`. `)}`);
  },
  'grant-read': (w, f) => said(grantsOf(w).grant(f.get('group'), 'read', f.get('what'))),
  'role-join': (w, f) => said(grantsOf(w).grant(f.get('who'), 'member', `role:${f.get('role')}`)),
  'edge-drop': (w, f) => said(grantsOf(w).drop(Number(f.get('id')))),
};
