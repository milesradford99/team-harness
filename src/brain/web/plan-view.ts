// How much of the subscription plan is used, shared by the overview, the model accounts and the page of an account
// (D-104). The data comes from plan.ts: it is updated with every task, and "Refresh" updates it too.
import { AGENT_NAMES } from '../../config/index.ts';
import type { PlanWindow } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import { percent, SPAN_NAMES } from '../../session/index.ts';
import { machineOf, planOf, readPlan, refreshPlan } from '../plan.ts';
import { accountOf } from './accounts.ts';
import { botsOf } from './bots.ts';
import type { Act, Web } from './context.ts';
import { type Html, html, trHtml, when } from './html.ts';
import { press, row } from './ui.ts';

const SPAN_MS: Record<PlanWindow['span'], number> = { '5h': 5 * 3600_000, week: 7 * 24 * 3600_000 };

/** Where the current time is in this period, to tell whether the usage is ahead of or behind an even pace. */
export function paceOf(
  span: PlanWindow['span'],
  resetsAt: number | undefined,
  now = Date.now(),
): { pos: number; pct: number; passed: string } | undefined {
  if (!resetsAt || resetsAt <= now) return undefined;
  const total = SPAN_MS[span];
  const elapsed = total - (resetsAt - now);
  if (elapsed <= 0 || elapsed >= total) return undefined;
  const ratio = elapsed / total;
  let passed: string;
  if (span === 'week') {
    passed = tr`Day ${Math.floor(elapsed / 86_400_000) + 1} of 7`;
  } else {
    const mins = Math.floor(elapsed / 60_000);
    const [h, m] = [Math.floor(mins / 60), mins % 60];
    const part = h && m ? tr`${h}h ${m}min` : h ? tr`${h}h` : tr`${m}min`;
    passed = tr`${part} of 5h passed`;
  }
  return { pos: +(ratio * 100).toFixed(1), pct: Math.round(ratio * 100), passed };
}

const paceNote = (usedPct: number, pacePct: number) =>
  usedPct > pacePct ? tr`above an even pace` : usedPct < pacePct ? tr`below an even pace` : tr`at an even pace`;

/**
 * One quota: its name, how much is used, a mark for the current time, and when it resets. After the reset time the
 * number is no longer right.
 */
export function windowRow({ span, models, used, resetsAt }: PlanWindow, now = Date.now()): Html {
  const name = [models, SPAN_NAMES[span]].filter(Boolean).join(tr`; `);
  if (resetsAt && resetsAt <= now) {
    return html`<div><span>${name}</span><span class="meter"></span><span>${trHtml`Reset ${when(resetsAt)}`}</span></div>`;
  }
  const n = percent(used);
  const kind = n >= 100 ? 'bad' : n >= 80 ? 'warn' : '';
  const pace = paceOf(span, resetsAt, now);
  const tip = pace ? tr`The mark is at ${pace.pct}% (${pace.passed}), ${paceNote(n, pace.pct)}` : '';
  const meter = tip
    ? html`<span class="meter ${kind}" title="${tip}" role="img" aria-label="${tip}"><i style="width:${n}%"></i><b style="left:${pace?.pos}%"></b></span>`
    : html`<span class="meter ${kind}" aria-hidden="true"><i style="width:${n}%"></i></span>`;
  return html`<div><span>${name}</span>${meter}<span>${trHtml`${n}% used${resetsAt && tr`, resets ${when(resetsAt)}`}`}</span></div>`;
}

const NONE = tr`No data yet`;

/** One row for an account. */
export function planRow(w: Web, key: string, title: Html | string): Html {
  const now = readPlan(w.state.db, key);
  const note = now
    ? html`<div class="quota">${now.windows.map((x) => windowRow(x))}</div>${trHtml`Updated ${when(now.at)}`}`
    : tr`${NONE}; shown after a task or a refresh`;
  const action = press('plan-refresh', tr`Refresh`, { kind: 'quiet mini', busy: tr`Reading`, with: { plan: key } });
  return row({ title, note, action });
}

const liveOf = (w: Web, key: string) =>
  readPlan(w.state.db, key)?.windows.filter((x) => !x.resetsAt || x.resetsAt > Date.now()) ?? [];

/** A cell in a table, only the percentage. */
export function planCell(w: Web, key: string): Html {
  const live = liveOf(w, key);
  if (!live.length) return html`<span class="soft">${NONE}</span>`;
  return html`${live.map((x) => html`<div class="small">${[x.models, SPAN_NAMES[x.span]].filter(Boolean).join(tr`; `)} ${percent(x.used)}%</div>`)}`;
}

/**
 * The sentence shown when choosing an account: how much of each quota is used, and when it resets if it is nearly used
 * up.
 */
export const planLine = (w: Web, key: string): string =>
  liveOf(w, key)
    .map((x) => {
      const back = x.used >= 0.8 && x.resetsAt ? tr`, resets ${when(x.resetsAt)}` : '';
      return tr`${[x.models, SPAN_NAMES[x.span]].filter(Boolean).join(' ')}: ${percent(x.used)}% used${back}`;
    })
    .join(tr`. `) || NONE;

/**
 * A cell in the list of bots: only draws the quota that is used the most, as it runs out first; says when it resets if
 * it is nearly used up.
 */
export function planMeter(w: Web, key: string): Html {
  const [most] = liveOf(w, key).sort((a, b) => b.used - a.used);
  if (!most) return html`<span class="soft">${NONE}</span>`;
  const n = percent(most.used);
  const kind = n >= 100 ? 'bad' : n >= 80 ? 'warn' : '';
  const back = n >= 80 && most.resetsAt ? tr`, resets ${when(most.resetsAt)}` : '';
  return html`<span class="meter ${kind}" aria-hidden="true"><i style="width:${Math.min(n, 100)}%"></i></span><div class="soft small">${[most.models, SPAN_NAMES[most.span]].filter(Boolean).join(' ')} ${n}%${back}</div>`;
}

/** The plans the bots are using, one per row; empty if there are none. */
export function plansInUse(w: Web): Html[] {
  const keys = new Set(botsOf(w).flatMap((b) => [planOf(b.settings) ?? [], b.settings.direct?.spares ?? []].flat()));
  return [...keys].map((key) => {
    const agent = machineOf(key);
    const title = agent
      ? tr`The ${AGENT_NAMES[agent]} login on this machine`
      : html`<a href="accounts/${key}">${accountOf(w, key)?.name ?? key}</a>`;
    return planRow(w, key, title);
  });
}

export const refreshPlanNow: Act = async (w, f) => {
  const key = f.get('plan');
  if (!plansKnown(w, key)) return { bad: tr`This account does not exist.` };
  try {
    const now = await refreshPlan(w.state, key);
    return now
      ? { good: tr`The plan usage was updated.` }
      : {
          bad: tr`Could not read the plan usage. Make sure the subscription account is signed in and try again later.`,
        };
  } catch (e) {
    return { bad: tr`Could not read the plan usage: ${(e as Error).message}` };
  }
};
const plansKnown = (w: Web, key: string) => {
  const a = accountOf(w, key);
  return a ? a.type !== 'key' : botsOf(w).some((b) => planOf(b.settings) === key);
};
