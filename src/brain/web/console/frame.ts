// The frame of the admin console: the grouped navigation on the left (the groups are in nav.ts), the title and content
// on the right. On small screens the navigation is behind a button.

import { tr } from '../../../lang/index.ts';
import { applyNote } from '../applying.ts';
import { hasSandboxed, type Screen, type Web } from '../context.ts';
import { historyOf } from '../data.ts';
import { type Html, html } from '../html.ts';
import { icon, logo } from '../icons.ts';
import { serviceOf } from '../running.ts';
import { GROUPS, type Item, itemOf } from './nav.ts';
import { chip } from './parts.ts';

/** Bots in direct mode have no approvals, so with only those the page would be empty. */
const SANDBOX_ONLY = new Set(['approvals']);

function running(w: Web): Html {
  const now = serviceOf(w);
  if (now.state === 'starting') return chip('warn', tr`The service is starting`);
  if (now.state === 'off') return chip('bad', tr`The service is not running`);
  return now.pulse.online ? chip('ok', tr`The service is running`) : chip('warn', tr`Reconnecting to Feishu`);
}

/** A way to find everything: if you do not know which page it is on, type what you want to do or its former name. */
const finder = (q: string) =>
  html`<form class="find" action="search" role="search">${icon('search')}<input type="search" name="q" value="${q}" placeholder="${tr`Search`}" aria-label="${tr`Search settings, members, groups and repositories`}"></form>`;

export function frame(w: Web, s: Screen, said: Html): Html {
  const here = itemOf(s.at);
  const waiting = historyOf(w).waiting().length;
  const boxed = hasSandboxed(w);
  const link = ({ path, name, icon: pic }: Item) =>
    (boxed || !SANDBOX_ONLY.has(path)) &&
    html`<a href="${path || './'}"${path === here?.path && html` aria-current="page"`}>${icon(pic)}${name}${path === 'approvals' && waiting > 0 && html`<span class="badge">${waiting}</span>`}</a>`;
  const up = s.up ?? (here && here.path !== s.at ? ([here.path, here.name] as const) : undefined);
  const crumbs =
    up &&
    html`<nav class="crumbs" aria-label="${tr`Location`}"><a href="${up[0]}">${up[1]}</a>${icon('right')}<span>${s.title}</span></nav>`;
  // The steps of the setup wizard write their own titles in the page.
  const title = !s.at.startsWith('guide/') && html`<h1>${s.heading ?? s.title}</h1>`;
  return html`<aside class="side"><div class="brand">${logo}Team Harness<label class="menu">${icon('menu')}<input type="checkbox" aria-label="${tr`Menu`}"></label></div>
<div class="drawer">${finder(s.at === 'search' ? (s.asked ?? '') : '')}<nav aria-label="${tr`Admin console`}">${GROUPS.map((g) => html`${g.name && html`<h3>${g.name}</h3>`}${g.items.map(link)}`)}</nav></div>
<p class="state"><a href="status">${running(w)}</a></p></aside>
<div class="main"><main><div class="top"><div>${crumbs}${title}${s.lead !== undefined && html`<p class="lead">${s.lead}</p>`}</div>${s.actions && html`<div class="acts">${s.actions}</div>`}</div>
${said}${applyNote(w)}${s.body}</main></div>`;
}
