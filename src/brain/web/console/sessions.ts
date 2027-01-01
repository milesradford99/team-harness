// Task records: each row in the list is a session; opening it shows from beginning to end what the agent received, did
// and answered.
import { AGENT_NAMES, type AgentKind } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { isPrivate } from '../../../policy/index.ts';
import {
  type PastTask,
  type PastTurn,
  type PastTurnQuery,
  pastSessions,
  pastTasks,
  pastTurns,
  scheduleTitle,
  whyNot,
} from '../../../session/index.ts';
import { botsOf, botTitle } from '../bots.ts';
import type { Part as Fragment, Screen, View, Web } from '../context.ts';
import { DAY, FIRST, hasTurns, keyOf, requestCounts, scheduleOf, turnsOf, usageOf, useOf } from '../data.ts';
import { type Html, html, type Part, stamp, table, trHtml, when } from '../html.ts';
import { recordOf, runningOf, type Section, type Session, sectionsOf, sessionsOf } from '../sessions.ts';
import { alert, copy } from '../ui.ts';
import {
  block,
  card,
  empty,
  facts,
  filters,
  firstLine,
  Names,
  pad,
  pageOf,
  pager,
  pickOne,
  STATUSES,
  search,
  statusChip,
  tag,
  toTurn,
} from './parts.ts';
import { live, section, spoken, type Talk } from './talk.ts';

const DAYS: [string, string][] = [
  ['1', tr`Past 24 hours`],
  ['7', tr`Past 7 days`],
  ['30', tr`Past 30 days`],
];

/**
 * For the main chat, says which chat; tasks started by the front and scheduled tasks have a name; other threads use
 * their first task as the title.
 */
function titleOf(w: Web, { turns }: Session, names: Names, tasks: PastTask[]): string {
  const [first] = turns as [PastTurn];
  const schedule = scheduleOf(w, first);
  if (schedule) return scheduleTitle(schedule);
  if (first.front) return isPrivate(first.group) ? names.of(first.group) : tr`Main chat of ${names.of(first.group)}`;
  return tasks.find((k) => k.threadKey === first.threadKey)?.title ?? firstLine(first.prompt);
}

function row(
  w: Web,
  s: Session,
  found: PastTurn[],
  names: Names,
  tasks: PastTask[],
  why: string | undefined,
  denied: number,
): Part[] {
  const last = found.at(-1) as PastTurn;
  const people = [...new Set(s.turns.map((t) => keyOf(t.commander)))];
  const said = s.turns.filter(spoken);
  const latest = said.length > 1 || last.front ? tr`Last: ${firstLine(said.at(-1)?.prompt ?? '')}` : '';
  return [
    stamp(last.createdAt),
    html`<a class="clip" href="${toTurn(last)}">${titleOf(w, s, names, tasks)}</a>${latest && html`<div class="soft small clip">${latest}</div>`}`,
    html`${names.person(people[0] ?? '')}${people.length > 1 && html`<div class="soft small">${trHtml`${people.length} people in all`}</div>`}`,
    names.link(last.group),
    html`${statusChip(last.status)}${denied > 0 && html` ${tag(tr`${denied} blocked`, 'warn')}`}${why && html`<div class="soft small clip">${why}</div>`}`,
  ];
}

export const sessionsPage: View = (w, { q }): Screen => {
  const use = useOf(w);
  const names = new Names(w, use);
  const get = (k: string) => q.get(k)?.trim() ?? '';
  const f = {
    text: get('text'),
    status: get('status'),
    group: get('group'),
    person: get('person'),
    bot: get('bot'),
    days: Number(get('days')) || 0,
  };
  const wanted: PastTurnQuery = {
    ...{ text: f.text, group: f.group, person: f.person },
    status: f.status ? [f.status] : undefined,
    bot: f.bot === FIRST ? '' : f.bot || undefined,
    since: f.days ? Date.now() - f.days * DAY : undefined,
  };
  const found = hasTurns(w) ? pastSessions(w.state.db, wanted) : [];
  const { list: sessionKeys, at } = pageOf(found, q);
  // The turns are only loaded for the sessions on this page.
  const list = sessionsOf(turnsOf(w, { ...wanted, sessionKeys }));
  const whole = new Map(sessionsOf(turnsOf(w, { sessionKeys })).map((s) => [s.key, s]));
  const counts = requestCounts(
    w,
    list.flatMap((s) => s.turns),
  );
  const denied = (s: Session) => s.turns.reduce((n, t) => n + (counts.get(t.id)?.denied ?? 0), 0);
  const tasks = pastTasks(w.state.db);
  const last = (s: Session) => s.turns.at(-1) as PastTurn;
  const why = whyNot(w.state.db, list.map(last));
  const rows = list.map((s) => row(w, whole.get(s.key) ?? s, s.turns, names, tasks, why.get(last(s).id), denied(s)));
  const choices = (keys: string[]) =>
    [...new Set(keys)].map((k): [string, string] => [k, names.of(k)]).sort((a, b) => a[1].localeCompare(b[1], 'zh'));
  // Not needed with only one bot; deleted ones can still be filtered.
  const bots = [...new Set([...botsOf(w).map((b) => b.id), ...use.map((u) => u.bot)])].map((id): [string, string] => [
    id ?? FIRST,
    botTitle(w, id),
  ]);
  const many = bots.length > 1;
  return {
    title: tr`Task records`,
    lead: tr`What the agent received, did and answered in each session, with the reason if something was not completed.`,
    at: 'sessions',
    body: html`${filters(
      'sessions',
      search('text', f.text, tr`Search the content of tasks`),
      pickOne('person', tr`All members`, choices(use.map((u) => u.person)), f.person),
      pickOne('group', tr`All groups`, choices(use.map((u) => u.group)), f.group),
      many && pickOne('bot', tr`All bots`, bots, f.bot),
      pickOne('status', tr`All states`, STATUSES, f.status),
      pickOne('days', tr`Any time`, DAYS, get('days')),
    )}${block(table([tr`Last task`, tr`Session`, tr`Requester`, tr`Group`, tr`Status`], rows, empty(tr`No sessions match`)), pager('sessions', q, at, found.length))}`,
  };
};

const talk = (w: Web, turns: PastTurn[], all: boolean): Talk => ({
  ...{ w, turns, all, names: new Names(w), tasks: pastTasks(w.state.db) },
  usage: new Map(usageOf(w, { sessionKey: turns[0]?.sessionKey }).map((u) => [u.turnId, u])),
});

/** A running turn is fetched every now and then; the whole page reloads once it has ended. */
export const livePart: Fragment = (w, { q }) => {
  const id = Number(q.get('turn'));
  const [t] = pastTurns(w.state.db, { id });
  if (t?.status !== 'running') return { go: t ? `sessions/${t.sessionKey}?turn=${id}` : 'sessions' };
  const turns = pastTurns(w.state.db, { sessionKey: t.sessionKey, limit: -1 }).reverse();
  const all = sectionsOf(turns, runningOf(w, { key: t.sessionKey, turns }));
  return live(talk(w, turns, false), all.find((s) => s.turn?.id === id) ?? { turn: t, entries: [] });
};

/** This many turns per page: a turn may have hundreds of tool calls. */
const PAGE = 10;

/** Which page to show: the one with the turn given in the address, otherwise the latest. */
function place(all: Section[], turns: PastTurn[], q: URLSearchParams) {
  const last = Math.max(1, Math.ceil(all.length / PAGE));
  const want = Number(q.get('turn'));
  // A follow-up merged into another task has no part of its own and goes to the part it was merged into.
  const joined = turns.find((t) => t.id === want && t.status === 'joined');
  const i = all.findLastIndex((s) => (joined ? !!s.turn && s.turn.id < want : s.turn?.id === want));
  const asked = Math.floor(Number(q.get('page'))) || last;
  const page = want && i >= 0 ? Math.floor(i / PAGE) + 1 : Math.min(last, Math.max(1, asked));
  return { list: all.slice((page - 1) * PAGE, page * PAGE), page, last };
}

function side(w: Web, { key, turns }: Session, list: Section[], names: Names): Html {
  const [first] = turns as [PastTurn];
  const people = [...new Set(turns.map((t) => keyOf(t.commander)))];
  const about = facts([
    [tr`Group`, names.link(first.group)],
    [tr`Requester`, people.map((k, i) => [i > 0 && tr`, `, names.link(k)])],
    ...(first.bot || botsOf(w).length > 1 ? [[tr`Bot`, botTitle(w, first.bot)] as [string, string]] : []),
    [tr`Agent`, AGENT_NAMES[first.agent as AgentKind] ?? first.agent],
    [tr`Started at`, when(first.createdAt)],
    [tr`Tasks`, tr`${turns.filter((t) => spoken(t) || t.origin === 'schedule').length}`],
  ]);
  const asked = list.flatMap(({ turn: t }) => (t && spoken(t) ? [t] : []));
  const toc = asked.map(
    (t) =>
      html`<li><a href="sessions/${key}?turn=${t.id}#t${t.id}"><span>${firstLine(t.prompt)}</span>${t.status !== 'done' && statusChip(t.status)}</a></li>`,
  );
  return html`<div class="beside">${card(tr`Basics`, pad(about))}${asked.length > 1 && card(tr`Tasks on this page`, html`<ol class="toc">${toc}</ol>`)}${card(tr`Take over the session`, pad(html`<p class="soft small">${tr`Continue this session in a terminal on this machine and hand it back when done.`}</p>${copy(`team-harness takeover ${key} --data-dir ${w.state.dataDir}`)}`))}</div>`;
}

const TROUBLE = {
  unreadable: alert(
    'warn',
    tr`Part of the process cannot be shown: the record file is too large or was replaced. For these tasks only the saved task and answer are shown.`,
  ),
  changed: alert(
    'warn',
    tr`This record was modified after the tasks ended and may not match what really happened. Approvals, access records and usage are not affected.`,
  ),
};

export const sessionPage: View = (w, { rest = '', q }): Screen | undefined => {
  const turns = pastTurns(w.state.db, { sessionKey: rest, limit: -1 }).reverse();
  if (!turns.length) return undefined;
  const session: Session = { key: rest, turns };
  const record = recordOf(w, session);
  const all = sectionsOf(turns, record.entries);
  const open = q.get('open') === 'all';
  const k = talk(w, turns, open);
  const { list, page, last } = place(all, turns, q);
  const go = (n: number, text: string) =>
    html`<a class="btn quiet mini" href="sessions/${rest}?page=${n}${open && '&open=all'}">${text}</a>`;
  return {
    title: titleOf(w, session, k.names, k.tasks),
    at: 'sessions',
    up: ['sessions', tr`Task records`],
    actions: html`<a class="btn quiet" href="sessions/${rest}?page=${page}${!open && '&open=all'}">${open ? tr`Hide the process` : tr`Show the whole process`}</a>`,
    body: html`${record.state === 'unreadable' && TROUBLE.unreadable}${record.changed && TROUBLE.changed}
<div class="cols split record"><div>${page > 1 && html`<div class="more">${go(page - 1, tr`Earlier tasks`)}</div>`}
${list.map((s) => section(k, s))}
${page < last && html`<div class="more">${go(page + 1, tr`Later tasks`)}</div>`}</div>${side(w, session, list, k.names)}</div>`,
  };
};
