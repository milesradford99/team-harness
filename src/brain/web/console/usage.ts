// Usage: by model, member, group and date.

import { tr } from '../../../lang/index.ts';
import type { TurnUsage } from '../../usage.ts';
import { hitRate, perModel } from '../../usage.ts';
import { botsOf, botTitle } from '../bots.ts';
import { type Screen, settingsOf, type View } from '../context.ts';
import { DAY, FIRST, pricesFile, turnsOf, usageOf } from '../data.ts';
import { day, type Html, html, table, trHtml } from '../html.ts';
import { copy, more } from '../ui.ts';
import { bars } from './chart.ts';
import { block, card, count, empty, filters, money, Names, pad, pickOne, stats } from './parts.ts';

const sum = (list: TurnUsage[], f: (t: TurnUsage) => number) => list.reduce((n, t) => n + f(t), 0);

function total(list: TurnUsage[]) {
  const input = sum(list, (t) => t.input);
  const cacheRead = sum(list, (t) => t.cacheRead);
  const cacheCreation = sum(list, (t) => t.cacheCreation);
  const known = Map.groupBy(
    list.filter((t) => t.cost !== undefined),
    (t) => t.currency,
  );
  const cost = [...known]
    .map(([c, l]) =>
      money(
        sum(l, (t) => t.cost ?? 0),
        c,
      ),
    )
    .join(' + ');
  return {
    input,
    cacheRead,
    cacheCreation,
    output: sum(list, (t) => t.output),
    searches: sum(list, (t) => t.searches),
    cost,
    unpriced: list.some((t) => t.cost === undefined),
  };
}

/** Adds up by key, the most used first; with ranked false in the original order. */
function summary(
  list: TurnUsage[],
  head: string,
  key: (t: TurnUsage) => string,
  show: (k: string) => Html | string,
  ranked = true,
) {
  const groups = [...Map.groupBy(list, key)];
  if (ranked) groups.sort(([, a], [, b]) => sum(b, (t) => t.input + t.output) - sum(a, (t) => t.input + t.output));
  return table(
    [head, tr`#Tasks`, tr`#Input`, tr`#Cache read`, tr`#Output`, tr`#Web searches`, tr`#Cache hit rate`, tr`#Cost`],
    groups.map(([k, l]) => {
      const t = total(l);
      return [
        k ? show(k) : tr`unknown`,
        l.length,
        count(t.input + t.cacheCreation),
        count(t.cacheRead),
        count(t.output),
        count(t.searches),
        `${(hitRate(t) * 100).toFixed(0)}%`,
        t.cost || '–',
      ];
    }),
    empty(tr`No usage in this period`),
  );
}

const RANGES: [string, string][] = [
  ['7', tr`Past 7 days`],
  ['90', tr`Past 90 days`],
];

export const usagePage: View = (w, { q }): Screen => {
  const days = Number(q.get('days')) || 30;
  const since = new Date(Date.now() - days * DAY).toISOString();
  const list = usageOf(w).filter((t) => t.at >= since);
  const names = new Names(w, turnsOf(w));
  const all = total(list);
  const byDate = [...list].sort((a, b) => b.at.localeCompare(a.at));
  const byDay = Map.groupBy(list, (t) => day(t.at));
  const tokens = Array.from({ length: days }, (_, i) => {
    const d = day(Date.now() - (days - 1 - i) * DAY);
    const n = sum(byDay.get(d) ?? [], (t) => t.input + t.cacheCreation + t.cacheRead + t.output);
    return { day: d, n, tip: tr`${count(n)} tokens` };
  });
  const model = settingsOf(w)?.model?.name ?? tr`model name`;
  const example = JSON.stringify({ [model]: { currency: 'CNY', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
  return {
    title: tr`Usage`,
    lead: tr`The tokens and cost of the models, by model, member, group and date.`,
    at: 'usage',
    body: html`${filters('usage', pickOne('days', tr`Past 30 days`, RANGES, String(days)))}
${stats([
  { label: tr`Tasks`, value: count(list.length) },
  {
    label: tr`Input tokens`,
    value: count(all.input + all.cacheCreation),
    note: tr`Cache read ${count(all.cacheRead)}`,
  },
  { label: tr`Output tokens`, value: count(all.output) },
  { label: tr`Cache hit rate`, value: `${(hitRate(all) * 100).toFixed(0)}%` },
  {
    label: tr`Cost`,
    value: all.cost || '–',
    note: all.unpriced ? tr`Some models have no price and are not included` : '',
  },
])}
${all.unpriced && block(pad(more(tr`Set the prices of the models`, html`<p>${trHtml`Enter the prices per million tokens in <code>${pricesFile(w)}</code>; they take effect after a refresh:`}</p>${copy(example)}`)))}
${card(
  tr`Tokens per day`,
  pad(
    bars(tokens, tr`usage`),
    more(
      tr`Details by day`,
      summary(
        byDate,
        tr`Date`,
        (t) => day(t.at),
        (k) => k,
        false,
      ),
    ),
  ),
)}
${card(
  tr`By model`,
  summary(
    perModel(list),
    tr`Model`,
    (t) => t.models[0]?.model ?? '',
    (k) => html`<code>${k}</code>`,
  ),
)}${card(
  tr`By member`,
  summary(list, tr`Member`, (t) => t.commander, names.link),
)}${card(
  tr`By group`,
  summary(list, tr`Group`, (t) => t.group, names.link),
)}${
  (botsOf(w).length > 1 || list.some((t) => t.bot)) &&
  card(
    tr`By bot`,
    summary(
      list,
      tr`Bot`,
      (t) => t.bot ?? FIRST,
      (k) => botTitle(w, k === FIRST ? undefined : k),
    ),
  )
}`,
  };
};
