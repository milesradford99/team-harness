// Running mode: switching between sandbox mode and direct mode (D-78). The model, login, line and credentials of both
// are kept, so switching back needs no new setup.
// The configuration of the other mode is a small mark in the database, and config.json only ever holds the one in use;
// credentials are always in secrets.json, not here.
// Until the mode to switch to is verified, the one in use does not change: what is entered for direct mode goes into
// w.draft first, and sandbox mode tries the model before writing.
// These pages are only in the setup wizard; after the installation the switch is on the settings page of the bot
// (console/bot-run.ts, D-116), with the same words about the effects and the same way of changing the configuration.
import {
  type Accounts,
  AGENT_NAMES,
  type Bot,
  firstBot,
  otherBots,
  parseSettings,
  type Settings,
  whyDirect,
} from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { ISP_KEY } from '../line.ts';
import { usesOwnLogin } from '../own-repos.ts';
import { tryKey } from './account-form.ts';
import { accountsOf, type Kept, kept, keptKey, type Mode } from './accounts.ts';
import { botsOf } from './bots.ts';
import { type Act, change, mark, marks, settingsOf, type Web } from './context.ts';
import { machineFine } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { dropLogin } from './login.ts';
import { computer, repairBox } from './repair.ts';
import { systemsOf } from './repos.ts';
import { alert, aside, button, checks, form, press, row, rows, sheet } from './ui.ts';

export type { Mode } from './accounts.ts';
export const MODES: Record<Mode, string> = { sandbox: tr`Sandbox mode`, direct: tr`Direct mode` };

/** The current mode; undefined if nothing is set up yet. */
export function modeOf(w: Web): Mode | undefined {
  const s = settingsOf(w);
  return s && (s.direct ? 'direct' : 'sandbox');
}

/**
 * The other mode is in use and the one to switch to was filled in before. Direct mode needs nothing filled in first.
 */
export const canSwitch = (w: Web, to: Mode): boolean => {
  const now = modeOf(w);
  return now !== undefined && now !== to && (to === 'direct' || kept(w, to)?.model !== undefined);
};

/** Direct mode is being set up but not switched to: sandbox mode is still in use. */
export const switching = (w: Web): boolean => w.draft !== undefined && modeOf(w) === 'sandbox';

/**
 * What the configuration would be as filled in: includes a draft that is not verified yet, otherwise it is the one in
 * use.
 */
export function planned(w: Web): Settings | undefined {
  const { draft } = w;
  if (!draft) return settingsOf(w);
  const { agent: _, line, ...rest } = entering(w, 'direct', undefined, draft.add);
  const next = { ...rest, ...(draft.agent ? { agent: draft.agent } : {}), direct: draft.direct };
  if (!draft.line) return { ...next, ...(line ? { line } : {}) };
  const { useLine: _use, ...own } = next;
  if (draft.line.value) return { ...own, line: draft.line.value };
  // Disabling the line concerns this bot; it stays if other bots still use it (D-89).
  const shared = line && otherBots({ ...own, line }).some((b) => b.settings.line);
  return { ...own, ...(shared ? { line, useLine: false } : {}) };
}

/** Starts setting up direct mode. What is in use stays until commitDraft. */
export function startDraft(w: Web, d: Pick<Settings, 'agent' | 'direct'>, add?: Accounts) {
  const { line } = w.draft ?? {};
  const own = { ...(d.agent ? { agent: d.agent } : {}), direct: d.direct ?? {} };
  parseSettings({ channel: 'terminal', accounts: { ...accountsOf(w), ...add }, ...own });
  w.draft = { ...own, ...(line ? { line } : {}), ...(add ? { add } : {}) };
}

/** The draft is verified: writes it to the configuration and switches to direct mode if needed. */
export function commitDraft(w: Web) {
  const next = planned(w);
  if (!w.draft || !next) return;
  const { password } = w.draft.line ?? {};
  enter(w, 'direct');
  if (password) w.state.secrets.set({ name: ISP_KEY }, password);
  change(w, {
    ...{ agent: next.agent, model: undefined, direct: next.direct, accounts: next.accounts },
    ...{ line: next.line, useLine: next.useLine },
  });
  w.draft = undefined;
}

/** Not signing in to this new account after all; the rest of what was filled in stays. */
export function forgetDraftLogin(w: Web) {
  if (!w.draft?.direct.account) return;
  const { add: _, direct, ...rest } = w.draft;
  const { account: _account, ...own } = direct;
  w.draft = { ...rest, direct: own };
}

/** Not switching after all: everything that was not saved is dropped. */
export function dropDraft(w: Web) {
  dropLogin(w);
  if (w.draft) w.line = undefined;
  w.draft = undefined;
}

/**
 * The configuration after switching to the other mode, not written yet. If it is already this mode or nothing is set
 * up, only the model changes. add is the account to register with it.
 */
export function entering(w: Web, to: Mode, model?: Settings['model'], add?: Accounts): Settings {
  const s = settingsOf(w) ?? { channel: 'terminal' as const, ...w.fresh };
  const now = modeOf(w);
  const other = now !== undefined && now !== to;
  const old = other ? kept(w, to) : undefined;
  const { agent, line, model: _, direct, ...rest } = s;
  // An agent that only works in direct mode cannot come into the sandbox: uses the earlier one of the sandbox, or
  // another is chosen in the form (model-step.ts).
  const same = to === 'sandbox' && whyDirect(agent) ? undefined : agent;
  const [useAgent, useLine] = [old ? old.agent : same, line ?? old?.line];
  const use = model ?? (other ? old?.model : s.model);
  const accounts = { ...accountsOf(w), ...add };
  return {
    ...rest,
    ...(Object.keys(accounts).length ? { accounts } : {}),
    ...(useAgent ? { agent: useAgent } : {}),
    ...(useLine ? { line: useLine } : {}),
    ...(to === 'direct' ? { direct: (other ? old?.direct : direct) ?? {} } : use ? { model: use } : {}),
  };
}

/**
 * About to switch to the other mode: notes the configuration the first bot is using, so switching back needs nothing
 * filled in again.
 */
export function park(w: Web) {
  const s = settingsOf(w);
  const now = modeOf(w);
  if (!s || !now) return;
  const { agent, model, direct } = s;
  const own = { agent, model, direct, ok: marks(w).has('model-ok') };
  mark(w, keptKey(now), JSON.stringify(own satisfies { [K in keyof Kept]: Kept[K] | undefined }));
}

/**
 * Switches to the other mode and notes the configuration in use. The first time in sandbox mode a model has to be
 * given. Does nothing if it is already this mode.
 */
export function enter(w: Web, to: Mode, model?: Settings['model'], add?: Accounts) {
  const now = modeOf(w);
  if (!now || now === to) return;
  const old = kept(w, to);
  const { agent: useAgent, line: useLine, model: useModel, direct, accounts } = entering(w, to, model, add);
  park(w);
  dropLogin(w);
  w.line = undefined;
  change(w, { agent: useAgent, line: useLine, model: useModel, direct, accounts });
  mark(w, 'model-ok', old?.ok ? String(Date.now()) : undefined);
}

const NOTES: Record<Mode, { lamp?: 'warn'; title: string; note: string }[]> = {
  direct: [
    {
      lamp: 'warn',
      title: tr`Other members will not be able to use the bot`,
      note: tr`After the switch only admins and separately authorized members can use it. To let others use it, authorize them one by one under "Members".`,
    },
    {
      title: tr`No sandbox and no approvals`,
      note: tr`Whoever can use it can have the agent do anything the current operating system user is allowed to do. It is only suitable for one person or a small team that trusts each other completely.`,
    },
    {
      title: tr`The agent will be able to read the data of sandbox mode`,
      note: tr`This includes API keys, the credentials of the code platforms and the task records of every group. Credentials that must not be read should first be deleted with team-harness key remove <name>.`,
    },
  ],
  sandbox: [
    {
      title: tr`The agent will run in the sandbox, and writing needs an approval`,
      note: tr`Groups have to be enabled before they can use it. The login of direct mode is kept but no longer used, and the files and logins of this machine cannot be used either.`,
    },
    {
      title: tr`Check the access rights`,
      note: tr`Agents in direct mode can change the data of Team Harness. After the switch, check that the access of members, groups and repositories is right.`,
    },
  ],
};

/** Code platforms connected with this machine's git login need credentials of their own in the sandbox (D-86). */
function lacksKeys(w: Web) {
  const names = systemsOf(w)
    .filter(usesOwnLogin)
    .map((s) => s.name);
  if (!names.length) return [];
  const note = tr`They use this machine's git login now, which is not available in the sandbox. After the switch, enter credentials under "Repositories > Connect repositories".`;
  return [{ lamp: 'warn' as const, title: tr`Credentials needed for ${names.join(tr`, `)}`, note }];
}

/** The agent in use only works in direct mode: in the sandbox it has to be another one, and this says which (D-92). */
function mustChange(w: Web, b: Bot | undefined) {
  const why = whyDirect(b?.settings.agent);
  if (!why) return [];
  const old = b?.id ? undefined : kept(w, 'sandbox');
  const how = old?.model
    ? tr`After the switch it uses ${AGENT_NAMES[old.agent ?? 'claude-code']}, which it used in sandbox mode before; switching back to direct mode restores the current one.`
    : tr`Choose the agent for sandbox mode below.`;
  return [{ lamp: 'warn' as const, title: tr`Another agent is needed`, note: `${why}${how}` }];
}

/** What the switch means for this bot, point by point; the first bot if not given. */
export const effects = (w: Web, to: Mode, b = botsOf(w)[0]): Html =>
  rows([...(to === 'sandbox' ? [...mustChange(w, b), ...lacksKeys(w)] : []), ...NOTES[to]].map(row));

/** In direct mode, but this machine lacks what the sandbox needs: says what is missing first and goes on as before. */
export function sandboxMissing(w: Web): Html | undefined {
  if (modeOf(w) !== 'direct' || machineFine(w, true)) return undefined;
  const list = computer(w, true);
  const bad = list.filter((c) => c.level === 'fail');
  return html`${alert('warn', tr`This machine cannot run the sandbox yet. Solve the items below and check again. Direct mode is still in use and not affected.`)}
${repairBox(w, list, 'guide/model?with=anthropic')}${sheet(checks(bad), html`<div class="end"><a class="btn" href="guide/model?with=anthropic">${tr`Check again`}</a></div>`)}
${aside(stay('sandbox'))}`;
}

/** Not switching after all, back to the mode as it was. */
const stay = (to: Mode) =>
  html`<a href="guide/model">${trHtml`Keep using ${MODES[to === 'direct' ? 'sandbox' : 'direct']}`}</a>`;

/** Shown all the time while setting up direct mode: which mode is in use now and how to give up. */
export const switchingNote = () =>
  alert(
    'warn',
    tr`Sandbox mode is still in use. It only switches to direct mode once the configuration below is verified.`,
    press('mode-cancel', tr`Cancel the switch`, { kind: 'quiet mini' }),
  );

export function switchSheet(w: Web, to: Mode): Html {
  return html`${sheet(
    html`<h2>${trHtml`Switch to ${MODES[to]}`}</h2><p>${tr`The configuration and credentials of both modes are kept, and you can switch back at any time. The Feishu configuration, members and task records are shared; existing threads start a new conversation.`}</p>
${effects(w, to)}`,
    form(
      'mode',
      tr`Switching`,
      html`<input type="hidden" name="to" value="${to}"><div class="end">${button(tr`Switch to ${MODES[to]}`)}</div>`,
    ),
  )}${aside(stay(to))}`;
}

const done = (to: Mode, setup: string) => ({
  go: setup,
  good: tr`Switched to ${MODES[to]}.`,
});

/** If it was verified before, switches right away; otherwise it has to be set up first and switches once it passes. */
const toDirect: Act = (w) => {
  const go = 'guide/model?with=direct';
  if (kept(w, 'direct')?.ok) {
    w.draft = undefined;
    enter(w, 'direct');
    return done('direct', go);
  }
  w.line = undefined;
  startDraft(w, entering(w, 'direct'));
  return { go };
};

const toSandbox: Act = async (w) => {
  const go = 'guide/model?with=anthropic';
  if (!machineFine(w, true)) return { go, bad: tr`Not switched: the sandbox of this machine did not pass the checks.` };
  if (kept(w, 'sandbox')?.ok) {
    enter(w, 'sandbox');
    return done('sandbox', 'guide/model');
  }
  const next = entering(w, 'sandbox');
  if (!next.model) return { go, bad: tr`Complete the setup of ${MODES.sandbox} first.` };
  const r = await tryKey(w, firstBot(next), { model: next.model, key: undefined });
  if ('bad' in r) return { go: 'guide/model?with=saved&edit=1', bad: tr`Not switched: ${r.bad}` };
  enter(w, 'sandbox', r.model);
  mark(w, 'model-ok', String(Date.now()));
  return done('sandbox', 'guide/model');
};

const switchMode: Act = (w, f, origin) => {
  const to: Mode = f.get('to') === 'direct' ? 'direct' : 'sandbox';
  if (modeOf(w) === to) return done(to, 'guide/model');
  if (!canSwitch(w, to))
    return { go: 'guide/model?with=anthropic', bad: tr`Complete the setup of ${MODES[to]} first.` };
  return (to === 'direct' ? toDirect : toSandbox)(w, f, origin);
};

export const modeActs: Record<string, Act> = {
  mode: switchMode,
  'mode-cancel': (w) => {
    dropDraft(w);
    return { go: 'guide/model', good: tr`Canceled; sandbox mode stays in use.` };
  },
};
