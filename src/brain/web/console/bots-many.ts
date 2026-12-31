// Changes several bots at once (D-116): first lists which ones change, which do not and why; each is verified
// separately, those that pass switch first, those that fail stay as they are, and the outcome of each is shown.
import { AGENT_NAMES, type Bot, isLogin, LOGIN_NAMES, LOGIN_OF } from '../../../config/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { type Models, modelsOf } from '../../models.ts';
import { ownAccount } from '../../own-login.ts';
import { MACHINE } from '../account-form.ts';
import { accountOf, accountsOf } from '../accounts.ts';
import { botTitle, GONE } from '../bots.ts';
import { type Act, type Part, settingsOf, type Visit, type Web } from '../context.ts';
import { type Html, html, trHtml } from '../html.ts';
import { OTHER } from '../model-choice.ts';
import { planLine } from '../plan-view.ts';
import { alert, button, field, form, later, more, press, row, rows, select } from '../ui.ts';
import { VENDORS, vendorOf } from '../vendors.ts';
import { ADD, at } from './account-add.ts';
import { accountNow, agentOf, modelName } from './bot-menu.ts';
import { runAt } from './bot-run.ts';
import { forBots, manyAt, pickOf, picksIn, type What, whatIn } from './bots-pick.ts';
import { accountName, type Goal, goalIn, saying, stepsOf } from './bots-plan.ts';
import { card, pad } from './parts.ts';

const tile = (href: string, name: string, note: string, on = false) =>
  html`<a href="${href}"${on && html` aria-current="true"`}>${name}<small>${note}</small></a>`;

/**
 * An account is listed if one of the selected bots can use it; if all of them only use this machine's login, says there
 * is nothing to change.
 */
function accountTiles(w: Web, bots: Bot[], now: string | undefined): Html {
  const types = new Set(bots.map((b) => (b.settings.direct ? LOGIN_OF[agentOf(b)] : 'key')));
  if ([...types].every((t) => !t)) {
    const names = [...new Set(bots.map((b) => AGENT_NAMES[agentOf(b)]))].join(tr`, `);
    return html`<p class="soft">${trHtml`${names} always use this machine's login, so there is no account to change.`}</p>`;
  }
  const list = Object.entries(accountsOf(w))
    .filter(([id, a]) => types.has(a.type) && (isLogin(a) || w.state.secrets.get(id) !== undefined))
    .map(([id, a]): [string, string, string] => [
      id,
      a.name,
      a.type === 'key' ? tr`API key, ${new URL(a.url).host}` : planLine(w, id),
    ]);
  if (types.has('claude') || types.has('antigravity'))
    list.push([MACHINE, tr`This machine's login`, tr`The agent's own login and settings`]);
  const add = [...types].flatMap((t) =>
    t
      ? [
          tile(
            `${ADD}?type=${t}&for=${forBots(bots)}`,
            t === 'key' ? tr`Add an API key` : tr`Sign in to a new ${LOGIN_NAMES[t]}`,
            tr`You come back here afterwards`,
          ),
        ]
      : [],
  );
  return html`<nav class="pick" aria-label="${tr`Account`}">${list.map(([id, name, note]) => tile(manyAt(bots, 'account', { account: id }), name, note, id === now))}${add}</nav>`;
}

const named = (w: Web, bots: Bot[]) => bots.map((b) => botTitle(w, b.id)).join(tr`, `);
const hidden = (bots: Bot[], what: What, to?: string) =>
  html`${bots.map((b) => html`<input type="hidden" name="pick" value="${pickOf(b)}">`)}<input type="hidden" name="set" value="${what}">${to !== undefined && html`<input type="hidden" name="${what}" value="${to}">`}`;
const cancel = html`<a class="btn quiet" href="bots">${tr`Cancel`}</a>`;

/** Before saving: which ones change, which do not and why. */
function preview(w: Web, bots: Bot[], goal: Goal): Html {
  const { what, to } = goal;
  const steps = stepsOf(w, bots, goal);
  const todo = steps.flatMap((s) => ('skip' in s ? [] : [s]));
  const why = new Map<string, Bot[]>();
  for (const s of steps) if ('skip' in s) why.set(s.skip, [...(why.get(s.skip) ?? []), s.b]);
  const verb = what === 'line' ? (to === 'on' ? tr`turn on for` : tr`turn off for`) : tr`change`;
  const from = [...new Set(todo.map((s) => s.from))].join(tr`, `);
  const same = todo.some((s) => s.needsModel) ? '' : tr`; the model and other settings stay the same`;
  const note =
    what === 'account'
      ? `${from} → ${accountName(w, to)}${same}`
      : to === 'on'
        ? tr`Model requests go through the network line`
        : tr`Model requests leave directly from this machine, and the model provider sees its address`;
  const a = accountOf(w, to);
  const far = todo.filter((s) => s.needsModel).map((s) => s.b);
  const ask =
    a?.type === 'key' &&
    far.length > 0 &&
    pad(
      field('name', tr`Model name`, {
        required: true,
        value: VENDORS[vendorOf(a)]?.models[0],
        choices: VENDORS[vendorOf(a)]?.models ?? [],
        hint: tr`For ${named(w, far)}: the provider changes, so the model has to change too, and the thinking effort and context window go back to the default.`,
      }),
    );
  return form(
    'bots-many',
    to === 'off' ? tr`Saving` : tr`Verifying one by one, up to 3 minutes`,
    hidden(bots, what, to),
    rows([
      ...(todo.length
        ? [
            row({
              lamp: 'ok',
              title: trHtml`<b>Will ${verb} ${todo.length} ${plural(todo.length, 'bot')}</b>: ${named(
                w,
                todo.map((s) => s.b),
              )}`,
              note,
            }),
          ]
        : []),
      ...[...why].map(([skip, list]) =>
        row({
          lamp: 'warn',
          title: trHtml`<b>Will not ${verb} ${list.length} ${plural(list.length, 'bot')}</b>: ${named(w, list)}`,
          note: skip,
        }),
      ),
    ]),
    ask,
    pad(
      html`<div class="acts">${todo.length > 0 && button(to === 'off' ? tr`Turn off for ${todo.length} ${plural(todo.length, 'bot')}` : tr`Verify and ${verb} ${todo.length} ${plural(todo.length, 'bot')}`)}${cancel}</div>`,
    ),
  );
}

/** What to change after selecting some, shown below the list. */
export function manyCard(w: Web, { q }: Visit): Html | undefined {
  const bots = picksIn(w, q.getAll('pick'));
  const what = whatIn(q.get('set'));
  if (!what || !bots.length) return undefined;
  const goal = goalIn(w, what, (k) => q.get(k) ?? '');
  const show = (title: string, body: Html) => html`<div id="many">${card(title, body)}</div>`;
  if (what === 'model') {
    const part = `bots-models?${new URLSearchParams(bots.map((b) => ['pick', pickOf(b)]))}`;
    const fields = html`<p class="soft small">${tr`They are verified one by one; those that cannot use this model stay as they are. The thinking effort and context window stay the same.`}</p>
${form('bots-many', tr`Verifying one by one, up to 3 minutes`, hidden(bots, what), later(part, tr`Reading the models`), html`<div class="acts">${button(tr`Verify and change ${bots.length} ${plural(bots.length, 'bot')}`)}${cancel}</div>`)}`;
    return show(tr`Change the model of the ${bots.length} selected ${plural(bots.length, 'bot')}`, pad(fields));
  }
  const after = goal && preview(w, bots, goal);
  if (what === 'account')
    return show(
      tr`Change the account of the ${bots.length} selected ${plural(bots.length, 'bot')}`,
      html`${pad(accountTiles(w, bots, goal?.to))}${after}`,
    );
  if (!settingsOf(w)?.line) return undefined;
  const set = (line: string) => manyAt(bots, 'line', { line });
  const tiles = html`<nav class="pick">${tile(set('on'), tr`Turn on`, tr`Model requests go through the network line`, goal?.to === 'on')}${tile(set('off'), tr`Turn off`, tr`Leave directly from this machine`, goal?.to === 'off')}</nav>`;
  return show(
    tr`Whether the ${bots.length} selected ${plural(bots.length, 'bot uses', 'bots use')} the network line`,
    html`${pad(tiles)}${after}`,
  );
}

/**
 * The models of several bots put together; if not all of them can use one, says which can. The same account is only
 * asked once.
 */
export const botsModels: Part = async (w, { q }) => {
  const bots = picksIn(w, q.getAll('pick'));
  const asked = new Map<string, Promise<Models | Error>>();
  const lists = bots.map((b) => {
    const { model, direct, line } = b.settings;
    const key = JSON.stringify([model?.account ?? [agentOf(b), direct?.account], line !== undefined]);
    const got = asked.get(key) ?? modelsOf(w.state, b).catch((e: Error) => e);
    asked.set(key, got);
    return got;
  });
  const can = new Map<string, { name: string; bots: Bot[] }>();
  const bad = new Set<string>();
  for (const [i, got] of (await Promise.all(lists)).entries()) {
    if (got instanceof Error) bad.add(got.message);
    else
      for (const m of got.list) {
        const one = can.get(m.id) ?? { name: m.name, bots: [] };
        one.bots.push(bots[i] as Bot);
        can.set(m.id, one);
      }
  }
  // Those that more bots can use come first, the rest in the provider's order.
  const list = [...can].sort(([, x], [, y]) => y.bots.length - x.bots.length);
  const label = (m: { name: string; bots: Bot[] }) =>
    m.bots.length < bots.length ? tr`${m.name} (only ${named(w, m.bots)})` : m.name;
  const failed = bad.size > 0 && alert('warn', tr`Some lists of models could not be read: ${[...bad].join(tr`. `)}`);
  const own = field(
    OTHER,
    tr`Model name`,
    list.length ? { hint: tr`If filled in, this is used.` } : { required: true },
  );
  if (!list.length) return html`${failed}${own}`;
  const options = list.map(([id, m]): [string, string] => [id, label(m)]);
  return html`${failed}${select('model', tr`Model`, [['', tr`Choose one`], ...options])}${more(tr`Use a model that is not listed`, own)}`;
};

interface Result {
  goal: Goal;
  list: { id: string; bad?: string; skip?: string }[];
}

/** How the change went, for each bot; shown only once, like the notice at the top of the page. */
export function manyResult(w: Web, { keep }: Visit): Html | undefined {
  if (!keep.result) return undefined;
  const { goal, list } = JSON.parse(keep.result) as Result;
  const { title, did, not } = saying(w, goal);
  const done = list.filter((x) => x.bad === undefined && x.skip === undefined).length;
  const lines = list.flatMap(({ id, bad, skip }) => {
    const [b] = picksIn(w, [id]);
    if (!b) return [];
    const name = botTitle(w, b.id);
    if (skip !== undefined) return [row({ lamp: 'wait', title: name, note: tr`Not changed: ${skip}` })];
    if (bad === undefined)
      return [row({ lamp: 'ok', title: name, note: tr`Done: ${did}, effective from the next task` })];
    const now = { account: tr`"${accountNow(w, b).name}"`, model: ` ${modelName(b)}`, line: '' }[goal.what];
    const { what, to } = goal;
    const again = press('bots-many', tr`Retry`, {
      ...{ kind: 'quiet mini', busy: tr`Verifying` },
      with: { pick: id, set: what, [what]: to, name: goal.name },
    });
    const own = html`<a class="btn quiet mini" href="${runAt(b.id, b.settings.direct ? 'direct' : 'sandbox')}&account=${to}">${b.settings.direct ? tr`Change the settings` : tr`Choose a model`}</a>`;
    const action = html`<div class="acts">${what === 'account' && own}${again}</div>`;
    return [
      row({
        lamp: 'bad',
        title: name,
        note: tr`This bot was ${not}${now && tr` and still uses ${now}`}. Reason: ${bad}`,
        action,
      }),
    ];
  });
  return card(
    tr`${title}: ${done} done${done < list.length ? tr`, ${list.length - done} not changed` : ''}`,
    rows(lines),
  );
}

const applyMany: Act = async (w, f) => {
  const bots = picksIn(w, f.all('pick'));
  const what = whatIn(f.get('set'));
  if (!what || !bots.length) return GONE;
  const goal = goalIn(w, what, (k) => (k === 'model' && f.get(OTHER)) || f.get(k));
  if (!goal)
    return {
      go: manyAt(bots, what),
      bad: tr`Choose ${{ account: tr`an account`, model: tr`a model or enter its name`, line: tr`on or off` }[what]}.`,
    };
  const steps = stepsOf(w, bots, goal);
  if (!goal.name && steps.some((s) => 'needsModel' in s && s.needsModel))
    return { go: manyAt(bots, what, { [what]: goal.to }), bad: tr`Enter the name of the model.` };
  const a = what === 'account' ? accountOf(w, goal.to) : undefined;
  if (isLogin(a) && steps.some((s) => 'run' in s) && !(await ownAccount(w.state, goal.to)))
    return {
      go: at(goal.to),
      bad: tr`The account "${a.name}" is not signed in, so no bot was changed. Sign in first.`,
    };
  const list = await Promise.all(
    steps.map(async (s) => {
      const id = pickOf(s.b);
      if ('skip' in s) return { id, skip: s.skip };
      const bad = await s.run().catch((e: Error) => e.message);
      return bad === undefined ? { id } : { id, bad };
    }),
  );
  const done = list.filter((x) => !('bad' in x) && !('skip' in x)).length;
  const { did, not } = saying(w, goal);
  const failed = list.some((x) => 'bad' in x);
  const keep = { result: JSON.stringify({ goal, list } satisfies Result) };
  if (!done) return { go: 'bots', bad: tr`The selected bots were all ${not}; the reasons are below.`, keep };
  return {
    go: 'bots',
    good: tr`${done} ${plural(done, 'bot')}: ${did}${failed ? tr`; the reasons why others were ${not} are below` : ''}.`,
    keep,
  };
};

export const manyActs: Record<string, Act> = { 'bots-many': applyMany };
