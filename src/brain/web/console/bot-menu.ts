// Changes a single setting of a bot (D-116): name, agent, account, model, thinking effort, context window. The list and
// the settings page use the same menu, and choosing submits to bot-change.ts.
// What needs several fields at once (changing the provider, switching modes) goes to bot-run.ts.
import {
  AGENT_EFFORTS,
  AGENT_NAMES,
  type AgentKind,
  type Bot,
  EFFORT_NAMES,
  isLogin,
  LOGIN_NAMES,
  LOGIN_OF,
} from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { pickOf } from '../../account-pick.ts';
import { chosenEffort, chosenModel, chosenWindow, modelsOf } from '../../models.ts';
import { planOf } from '../../plan.ts';
import { BOXED_AGENTS, MACHINE, NEW } from '../account-form.ts';
import { accountOf, accountsOf, keyAccounts } from '../accounts.ts';
import { anyOf } from '../bot-edit.ts';
import { botTitle } from '../bots.ts';
import type { Part, Web } from '../context.ts';
import { FIRST } from '../data.ts';
import { type Part as Content, type Html, html, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { OTHER } from '../model-choice.ts';
import { planLine } from '../plan-view.ts';
import { alert, button, field, form, more, menu as popMenu } from '../ui.ts';
import { SIZES, windowName } from '../window.ts';
import { runAt, which } from './bot-run.ts';

export const agentOf = (b: Bot): AgentKind => b.settings.agent ?? 'claude-code';

/** One menu of this bot. */
const menu = (b: Bot, what: string, label: string, text: Content, body: Content, trigger?: string): Html =>
  popMenu(`${what}-${b.id ?? FIRST}`, label, text, body, trigger);

interface Choice {
  value: string;
  title: Content;
  note?: Content;
  on?: boolean;
}
const BUSY = tr`Verifying`;
/** A column of choices; a click changes to it. The one in use has a check mark and cannot be clicked. */
const options = (action: string, b: Bot, name: string, list: Choice[]) =>
  form(
    action,
    BUSY,
    which(b.id),
    html`<ul>${list.map(
      ({ value, title, note, on }) =>
        html`<li><button class="it" name="${name}" value="${value}"${on && html` disabled aria-current="true"`}><span>${title}${note && html`<small>${note}</small>`}</span>${on && icon('check')}</button></li>`,
    )}</ul>`,
  );
/** A row of short choices. */
const chips = (b: Bot, title: string, name: string, list: [string, string][], now: string) =>
  html`<p class="tt">${title}</p>${form(
    'bot-model',
    BUSY,
    which(b.id),
    html`<div class="seg">${list.map(([v, text]) => html`<button name="${name}" value="${v}"${v === now && html` disabled aria-current="true"`}>${text}</button>`)}</div>`,
  )}`;
const go = (href: string, title: string, note: string) =>
  html`<li><a class="it" href="${href}"><span>${title}<small>${note}</small></span></a></li>`;

export function agentMenu(b: Bot, trigger?: string, text: Content = AGENT_NAMES[agentOf(b)]): Html {
  const { direct } = b.settings;
  const now = agentOf(b);
  const list = (direct ? (Object.keys(AGENT_NAMES) as AgentKind[]) : BOXED_AGENTS).map((a): Choice => {
    const type = LOGIN_OF[a];
    const note = direct && (type ? tr`Uses a ${LOGIN_NAMES[type]}` : tr`Uses this machine's login`);
    return { value: a, title: AGENT_NAMES[a], on: a === now, ...(note ? { note } : {}) };
  });
  const tip = direct
    ? tr`After the change, the model and thinking effort go back to the default.`
    : tr`Antigravity only works in direct mode and is not listed.`;
  return menu(
    b,
    'agent',
    tr`Change the agent`,
    text,
    html`${options('bot-agent', b, 'agent', list)}<p class="tip">${tip}</p>`,
    trigger,
  );
}

/** What the account in use is called; if the first choice is used up and it switched to a backup account, that one. */
export function accountNow(w: Web, b: Bot): { name: string; note: string; id?: string } {
  const { model, direct } = b.settings;
  const first = model?.account ?? direct?.account;
  if (!first) return { name: tr`This machine's login`, note: tr`The login of ${AGENT_NAMES[agentOf(b)]} itself` };
  const id = pickOf(w.state.db, b)?.now ?? first;
  const a = accountOf(w, id);
  const kind = isLogin(a) ? LOGIN_NAMES[a.type] : tr`API key`;
  return { id, name: a?.name ?? id, note: id === first ? kind : tr`Backup account` };
}

function boxedAccounts(w: Web, b: Bot): Html {
  const { model } = b.settings;
  const all = keyAccounts(accountsOf(w));
  const near = all.filter(([id, a]) => a.url === model?.url && w.state.secrets.get(id) !== undefined);
  const far = all.filter(([id]) => !near.some(([x]) => x === id));
  const at = runAt(b.id, 'sandbox');
  return html`${options(
    'bot-account',
    b,
    'account',
    near.map(([id, a]) => ({ value: id, title: a.name, note: new URL(a.url).host, on: id === model?.account })),
  )}<ul>${far.map(([id, a]) => go(`${at}&account=${id}`, a.name, tr`${new URL(a.url).host}; a model has to be chosen`))}${go(`${at}&with=anthropic`, tr`Add an API key`, tr`Use another account or provider`)}</ul><p class="tip">${tr`Sandbox mode can only use API keys.`}</p>`;
}

function directAccounts(w: Web, b: Bot): Html {
  const agent = agentOf(b);
  const type = LOGIN_OF[agent];
  const { account } = b.settings.direct ?? {};
  if (!type)
    return html`<p class="tip">${trHtml`${AGENT_NAMES[agent]} always uses the login and settings of this machine.`}</p>`;
  const logins = Object.entries(accountsOf(w)).filter(([, a]) => a.type === type);
  return html`${options('bot-account', b, 'account', [
    ...logins.map(([id, a]) => ({ value: id, title: a.name, note: planLine(w, id), on: id === account })),
    {
      value: MACHINE,
      title: tr`This machine's login`,
      note: tr`The login and settings of ${AGENT_NAMES[agent]} itself`,
      on: !account,
    },
    { value: NEW, title: tr`Sign in to a new ${LOGIN_NAMES[type]}`, note: tr`Used for this bot once signed in` },
  ])}<p class="tip">${tr`Direct mode cannot use API keys, so they are not listed.`}</p>`;
}

export const accountMenu = (w: Web, b: Bot, trigger?: string, text: Content = accountNow(w, b).name): Html =>
  menu(
    b,
    'account',
    tr`Change the account`,
    text,
    b.settings.direct ? directAccounts(w, b) : boxedAccounts(w, b),
    trigger,
  );

export const modelName = (b: Bot) => chosenModel(b.settings) ?? tr`Default model`;
export function modelNote(b: Bot): string {
  const [effort, size] = [chosenEffort(b.settings), chosenWindow(b.settings)];
  const level = effort ? tr`Thinking effort: ${EFFORT_NAMES[effort]}` : tr`Default effort`;
  return size ? tr`${level}, context ${windowName(size)}` : level;
}

/** Which models can be chosen has to be asked from the agent or provider, so only when the menu is opened. */
export function modelMenu(b: Bot, trigger?: string, text: Content = modelName(b)): Html {
  const size = String(chosenWindow(b.settings) ?? '');
  const sizes = !size || SIZES.includes(size) ? SIZES : [size, ...SIZES];
  const efforts = AGENT_EFFORTS[agentOf(b)].map((e): [string, string] => [e, EFFORT_NAMES[e]]);
  const body = html`<p class="tt">${tr`Model`}</p><div data-open="part/bot-models?bot=${b.id ?? ''}"><p class="wait busy">${tr`Reading the models`}</p></div>
${more(tr`Use a model that is not listed`, form('bot-model', BUSY, which(b.id), html`<div class="line">${field(OTHER, tr`Model name`, { required: true })}${button(tr`Verify and change`, 'quiet')}</div>`))}<hr>
${chips(b, tr`Thinking effort`, 'effort', [['', tr`Default`], ...efforts], chosenEffort(b.settings) ?? '')}
${chips(b, tr`Context window`, 'context', [['', tr`Default`], ...sizes.map((n): [string, string] => [n, windowName(n)])], size)}`;
  return menu(b, 'model', tr`Change the model`, text, body, trigger);
}

const MANY = 12;
export const botModels: Part = async (w, { q }) => {
  const b = anyOf(w, q.get('bot') || undefined);
  if (!b) return { go: 'bots' };
  const chosen = chosenModel(b.settings) ?? '';
  const known = chosen ? [{ value: chosen, title: chosen, on: true }] : [];
  try {
    const { current, list, refused } = await modelsOf(w.state, b);
    const auto: Choice[] = b.settings.direct
      ? [
          {
            value: '',
            title: tr`Default, from the agent's own settings`,
            on: !chosen,
            ...(!chosen && current ? { note: current } : {}),
          },
        ]
      : [];
    const has = list.some((m) => m.id === chosen);
    const all = [
      ...auto,
      ...(has ? [] : known),
      ...list.map((m) => ({ value: m.id, title: m.name, on: m.id === chosen })),
    ];
    const why = refused
      ? tr`The provider refused to list its models (${refused})`
      : tr`The provider does not list its models`;
    const find =
      list.length > MANY &&
      html`<input type="search" data-filter="#model-${b.id ?? FIRST} [data-open] li" placeholder="${tr`Search models`}" aria-label="${tr`Search models`}">`;
    return html`${find}${options('bot-model', b, 'model', all)}${!list.length && html`<p class="tip">${trHtml`${why}. Enter the name below.`}</p>`}`;
  } catch (e) {
    return html`${alert('bad', tr`Cannot read the list of models: ${(e as Error).message}`)}${options('bot-model', b, 'model', known)}`;
  }
};

export const nameMenu = (w: Web, b: Bot, text: Content, trigger: string): Html =>
  menu(
    b,
    'name',
    tr`Change the name`,
    text,
    html`${form(
      'bot-name',
      tr`Saving`,
      which(b.id),
      html`<div class="line">${field('title', tr`Name`, { value: botTitle(w, b.id), required: true })}${button(tr`Save`)}</div>`,
    )}<p class="tip">${trHtml`${b.id ? tr`Only used in the admin console and on approval cards` : tr`Only used in the admin console`}. The name in Feishu is changed on the open platform.`}</p>`,
    trigger,
  );

/** Which subscription it uses now; missing for those billed by usage or whose usage cannot be seen. */
export const planKey = (w: Web, b: Bot): string | undefined => {
  const key = planOf(b.settings);
  return key && (accountNow(w, b).id ?? key);
};
