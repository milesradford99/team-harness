// The overview: first whether the bots work and whether something needs attention, then what has to be handled
// (todos.ts), the state of each bot and the use in the last 7 days.

import { plural, tr } from '../../../lang/index.ts';
import type { PastTurn } from '../../../session/index.ts';
import { botsOf, botTitle, stateOf } from '../bots.ts';
import { hasSandboxed, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { activity, DAY, FIRST, keyOf, turnsOf, usageOf } from '../data.ts';
import { buildingBox } from '../environment.ts';
import { type Html, html, stamp, trHtml } from '../html.ts';
import { plansInUse } from '../plan-view.ts';
import { computer, repairBox } from '../repair.ts';
import { outdated } from '../running.ts';
import { row, rows } from '../ui.ts';
import { modeName, runs, signOf } from './bots.ts';
import { card, chip, empty, money, Names, stats, whyLink } from './parts.ts';
import { type Todos, todosOf } from './todos.ts';
import { tourCard } from './tour.ts';
import { lockedOut } from './troubles.ts';
import { turnTable } from './turns.ts';

function week(w: Web, turns: PastTurn[]): Html {
  const [now, last] = [7, 14].map((n) => Date.now() - n * DAY) as [number, number];
  const at = (t: PastTurn) => Date.parse(t.createdAt);
  const mine = turns.filter((t) => at(t) > now);
  const before = turns.filter((t) => at(t) > last && at(t) <= now).length;
  const ended = mine.filter((t) => ['done', 'failed', 'interrupted'].includes(t.status));
  const done = ended.filter((t) => t.status === 'done').length;
  const since = new Date(now).toISOString();
  const cost = Map.groupBy(
    usageOf(w).filter((u) => u.at > since),
    (u) => (u.cost === undefined ? '' : u.currency),
  );
  const spent = [...cost]
    .filter(([c]) => c)
    .map(([c, l]) =>
      money(
        l.reduce((n, u) => n + (u.cost ?? 0), 0),
        c,
      ),
    );
  return stats([
    { label: tr`Tasks in the last 7 days`, value: mine.length, note: tr`${before} in the 7 days before` },
    {
      label: tr`Active members`,
      value: activity(mine, (t) => keyOf(t.commander)).size,
      note: tr`from ${activity(mine, (t) => t.group).size} ${plural(activity(mine, (t) => t.group).size, 'group')}`,
    },
    {
      label: tr`Completed`,
      value: ended.length ? `${Math.round((done / ended.length) * 100)}%` : '–',
      note: ended.length ? tr`${ended.length - done} not completed` : tr`No data yet`,
    },
    {
      label: tr`Model cost`,
      value: spent.join(' + ') || '–',
      note: cost.has('') ? trHtml`Some models have <a href="usage">no price set</a>` : '',
    },
  ]);
}

/** One conclusion in the place of the title. */
function conclusion(w: Web, { broken, now }: Todos): string {
  const rest = now.length
    ? tr`${now.length} ${plural(now.length, 'item needs', 'items need')} your attention`
    : tr`Nothing needs your attention`;
  if (broken) return broken;
  return settingsOf(w)?.channel === 'feishu' ? tr`The bots are running normally. ${rest}` : rest;
}

/** Whether each bot works now and when it was last used. */
function bots(w: Web, turns: PastTurn[]): Html {
  const locked = new Set(lockedOut(w, turns).map((x) => x.bot));
  const lines = botsOf(w).map((b) => {
    const last = turns.find((t) => t.bot === b.id);
    const good = stateOf(w, b.id) === 'on' && !locked.has(b.id);
    return row({
      lamp: good ? 'ok' : 'bad',
      title: html`<a href="bots/${b.id ?? FIRST}"><b>${botTitle(w, b.id)}</b></a>`,
      note: html`${trHtml`${modeName(b)}, ${runs(b)}`}${last && trHtml`, last used ${stamp(last.createdAt)}`}`,
      action: locked.has(b.id) ? chip('bad', tr`Cannot reach the model`) : signOf(w, b.id),
    });
  });
  return card(tr`Bots`, rows(lines), html`<a href="bots">${tr`Manage the bots`}</a>`);
}

export const overview: View = (w): Screen => {
  const turns = turnsOf(w);
  const names = new Names(w, turns);
  const list = todosOf(w, turns, names);
  const plans = plansInUse(w);
  return {
    title: tr`Overview`,
    heading: conclusion(w, list),
    at: '',
    actions: whyLink(),
    body: html`${outdated(w)}${buildingBox(w, '')}${repairBox(w, computer(w), '', hasSandboxed(w))}${tourCard(w, turns)}${card(tr`To do`, list.now.length ? rows(list.now) : empty(tr`Nothing to do`, tr`Approvals, problems and credentials about to expire are shown here.`), list.now.length > 0 && html`<span class="soft">${tr`Items: ${list.now.length}`}</span>`)}
${settingsOf(w)?.channel === 'feishu' && bots(w, turns)}
${plans.length > 0 && card(tr`Plan usage`, rows(plans), html`<a href="accounts">${tr`Manage the accounts`}</a>`)}
${list.later.length > 0 && card(tr`When you have time`, rows(list.later))}
${week(w, turns)}
${card(tr`Recent tasks`, turnTable(w, turns.slice(0, 5), names), html`<a href="sessions">${tr`View all`}</a>`)}`,
  };
};
