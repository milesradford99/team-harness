// The approvals, access records and usage of a task, and the table of tasks shared by the pages. How it was done is in
// the conversation record (sessions.ts).

import { tr } from '../../../lang/index.ts';
import { type PastTicket, TICKET_MS } from '../../../policy/index.ts';
import { type PastTurn, whyNot } from '../../../session/index.ts';
import type { PastCall } from '../../../tools/index.ts';
import { size, type TurnUsage } from '../../usage.ts';
import type { Screen, View, Web } from '../context.ts';
import { isGroup, keyOf, requestCounts, type TurnData, turnData } from '../data.ts';
import { type Html, html, stamp, table, trHtml, when } from '../html.ts';
import { alert, more } from '../ui.ts';
import {
  card,
  chip,
  cols,
  count,
  empty,
  facts,
  firstLine,
  lasted,
  money,
  Names,
  pad,
  statusChip,
  tag,
  toTurn,
} from './parts.ts';

export function turnTable(w: Web, turns: PastTurn[], names: Names, hide: 'group' | 'person' | '' = ''): Html {
  const counts = requestCounts(w, turns);
  const why = whyNot(w.state.db, turns);
  const cells = (t: PastTurn) => {
    const denied = counts.get(t.id)?.denied ?? 0;
    return [
      stamp(t.createdAt),
      html`<a class="clip" href="${toTurn(t)}">${firstLine(t.prompt)}</a>`,
      hide !== 'person' && names.person(keyOf(t.commander)),
      hide !== 'group' && names.link(t.group),
      html`${statusChip(t.status)}${denied > 0 && html` ${tag(tr`${denied} blocked`, 'warn')}`}${why.has(t.id) && html`<div class="soft small clip">${why.get(t.id)}</div>`}`,
    ];
  };
  const heads = [tr`Time`, tr`Task`, tr`Requester`, tr`Group`, tr`Status`];
  const drop = hide === 'person' ? 2 : hide === 'group' ? 3 : -1;
  const keep = <T>(list: T[]) => list.filter((_, i) => i !== drop);
  return table(
    keep(heads),
    turns.map((t) => keep(cells(t))),
    empty(tr`No tasks match`),
  );
}

const CHOICE = (choice: string | undefined) => {
  if (choice === 'once') return tr`Approved, only this time`;
  if (choice === 'person') return tr`Approved long-term`;
  if (choice === 'reject') return tr`Rejected`;
  if (choice === 'job') return tr`Approved long-term for this scheduled task`;
  if (choice === 'have') return tr`Approved automatically because of existing long-term access`;
  return choice ? tr`Approved long-term for the ${choice.replace(/^role:/, '')} role` : '';
};

export function decision(names: Names, t: PastTicket): Html {
  if (t.decidedBy)
    return html`${chip(t.choice === 'reject' ? 'bad' : 'ok', CHOICE(t.choice))}<div class="soft small">${names.link(keyOf(t.decidedBy))}</div>`;
  return t.status === 'waiting' && t.createdAt > Date.now() - TICKET_MS
    ? chip('warn', tr`Waiting for approval`)
    : chip('off', tr`Expired`);
}

/** Turns `write gitlab/shop/x` in the network records into the words of the interface. */
const touched = (action: string) =>
  action === 'web'
    ? tr`public website`
    : action.replace(/^(graphql )?(read|write) /, (_, g, a) => `${g ?? ''}${a === 'read' ? tr`Read` : tr`Write`} `);

function requests({ requests: list, approvals }: TurnData, names: Names): Html {
  const by = (ticket: string | undefined) => {
    const t = ticket ? approvals.get(ticket) : undefined;
    return (
      t && html`<div class="small soft">${trHtml`Approval request <code>${t.id}</code>`}</div>${decision(names, t)}`
    );
  };
  return table(
    [tr`Time`, tr`Result`, tr`Target`, tr`Request`, tr`Credential used`, tr`Allowed by`],
    list.map((r) => [
      stamp(r.at),
      r.verdict === 'allow' ? chip('ok', tr`Allowed`) : chip('bad', tr`Blocked`),
      html`${touched(r.action) || html`<span class="soft">${tr`not recognized`}</span>`}${r.verdict === 'deny' && html`<div class="soft small">${r.reason}</div>`}`,
      html`<code>${r.method} ${r.host}${r.path}</code>`,
      r.credential || html`<span class="soft">${tr`None`}</span>`,
      html`${r.grantedBy?.split(/、|, /).map((x, i) => [i > 0 && tr`, `, isGroup(x) || x.includes(':') ? names.link(x) : x])}${by(r.ticket)}`,
    ]),
    empty(tr`No external access on record`),
  );
}

const OUTCOME = { ok: chip('ok', tr`Succeeded`), failed: chip('bad', tr`Failed`), denied: chip('bad', tr`Blocked`) };

/**
 * Records of tool calls. person: also says whose they are; within one task it is always the same person, so it is left
 * out.
 */
export function callTable(calls: PastCall[], names: Names, person = false): Html {
  const shown = (p: Record<string, string>) => {
    const text = Object.entries(p)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    if (!text) return html`<span class="soft">${tr`None`}</span>`;
    const short = firstLine(text);
    return short === text ? html`<code>${text}</code>` : more(short, html`<pre>${text}</pre>`);
  };
  const heads = [
    tr`Time`,
    ...(person ? [tr`Requester`] : []),
    tr`Action`,
    tr`Arguments`,
    tr`Result`,
    tr`Credential used`,
    tr`Allowed by`,
  ];
  const rows = calls.map((c) => [
    stamp(c.at),
    ...(person ? [names.link(c.commander)] : []),
    html`${person ? c.action : `${c.tool} ${c.action}`}<div class="soft small">${c.access === 'read' ? tr`Read` : tr`Write`}${c.resource.startsWith(`tools/${c.tool}/`) && ` ${c.resource.slice(`tools/${c.tool}/`.length)}`}</div>`,
    shown(c.params),
    html`${OUTCOME[c.outcome]}<div class="soft small">${c.reason || (c.outcome === 'ok' && tr`${count(c.bytes)} bytes, ${(c.ms / 1000).toFixed(1)}s`)}</div>`,
    c.keys || html`<span class="soft">${tr`None`}</span>`,
    html`${c.grantedBy && names.link(c.grantedBy)}${c.ticket && html`<div class="small soft">${trHtml`Approval request <code>${c.ticket}</code>`}</div>`}${person && html`<div class="small"><a class="keep" href="turns/${c.turnId}">${tr`View the task`}</a></div>`}`,
  ]);
  return table(heads, rows, empty(tr`No calls on record`));
}
/** The model really used; if there was more than one, how much of each. */
const used = ({ models }: TurnUsage) =>
  models.length === 0
    ? html`<span class="soft">${tr`not recorded`}</span>`
    : html`${models.map((m) => html`<div>${m.model}${m.served && html`<span class="soft">${trHtml` (the provider returned ${m.served})`}</span>`}${models.length > 1 && html` <span class="soft">${count(size(m))} Token</span>`}</div>`)}`;

/**
 * People in the same thread share a working directory, so requests in the access records may also come from scripts
 * they left behind.
 */
const before = (people: TurnData['before'], names: Names) =>
  html`${people.map((p, i) => [i > 0 && tr`, `, names.person(keyOf(p))])}<div class="soft small">${tr`They share the working directory with this task, so the access records may contain requests from scripts they left behind`}</div>`;

export const turnPage: View = (w, { rest = '' }): Screen | undefined => {
  const d = turnData(w, Number(rest));
  if (!d) return undefined;
  const { turn: t, usage: u } = d;
  const names = new Names(w, [d.turn]);
  const about = facts([
    [tr`Requester`, names.person(keyOf(t.commander))],
    ...(d.before.length ? [[tr`Earlier requesters`, before(d.before, names)] as [string, Html]] : []),
    [tr`Group`, names.link(t.group)],
    [tr`Started at`, when(t.createdAt)],
    [tr`Time taken`, lasted(t)],
  ]);
  const usage = u
    ? facts([
        [tr`Model`, used(u)],
        [tr`Model requests`, tr`${count(u.requests)} altogether`],
        [tr`Input tokens`, tr`${count(u.input + u.cacheCreation)} (cache read ${count(u.cacheRead)})`],
        [tr`Output tokens`, count(u.output)],
        ...(u.searches ? [[tr`Web searches`, tr`${count(u.searches)} altogether`] as [string, string]] : []),
        [tr`Cost`, u.cost === undefined ? tr`no price set` : money(u.cost, u.currency)],
      ])
    : html`<p class="soft">${tr`This task did not call a model.`}</p>`;
  const tickets = d.tickets.map((x) => [
    html`<code>${x.id}</code>`,
    x.resource,
    html`<code>${x.request}</code>`,
    decision(names, x),
    stamp(x.createdAt),
  ]);
  return {
    title: tr`Task #${t.id}`,
    at: 'sessions',
    up: [toTurn(t), tr`Session`],
    actions: trHtml`${statusChip(t.status)}<a class="btn quiet" href="${toTurn(t)}">View the session</a>`,
    body: html`${card(tr`Task content`, pad(html`<blockquote>${t.prompt || tr`(no text)`}</blockquote>${t.error && alert('bad', t.error)}`))}
${cols(card(tr`Basics`, pad(about)), card(tr`Usage`, pad(usage)))}
${tickets.length > 0 && card(tr`Approvals`, table([tr`Approval request`, tr`Write access to`, tr`Triggered by the request`, tr`Result`, tr`Time`], tickets, ''))}${card(tr`Access records`, requests(d, names))}${d.calls.length > 0 && card(tr`Tool calls`, callTable(d.calls, names))}
`,
  };
};
