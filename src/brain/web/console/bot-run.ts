// What needs several fields at once: switching the mode, using another provider's API key, signing in to a new account
// (D-88, D-116). Changing a single setting is in bot-menu.ts.
// Saved only after being verified; if that fails, what is in use stays.
import {
  type Accounts,
  type AgentKind,
  type Bot,
  type DirectRun,
  LOGIN_OF,
  type ModelSettings,
  type RunSettings,
  whyDirect,
} from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { loginLine, ownAccount } from '../../own-login.ts';
import {
  agentNow,
  agentTiles,
  BOXED_AGENTS,
  boxedIn,
  boxedSelect,
  KEY_KEEP,
  keyFields,
  keyIn,
  loginIn,
  loginNow,
  loginSelect,
  MACHINE,
  NEW,
} from '../account-form.ts';
import { accountsOf, kept, type Mode } from '../accounts.ts';
import { anyIn, anyOf, hrefOf, runOf, trialOf, tryRun } from '../bot-edit.ts';
import { GONE } from '../bots.ts';
import { type Act, type Form, type Reply, settingsOf, type Visit, type Web } from '../context.ts';
import { effortIn, effortSelect } from '../effort.ts';
import { machineFine } from '../guide.ts';
import { type Html, html, trHtml } from '../html.ts';
import { lineLink } from '../line-step.ts';
import { beginLogin, dropLogin, handIn, signIn, waitingLogin } from '../login.ts';
import { effects, MODES } from '../mode-step.ts';
import { keptSpares, lasting } from '../spares.ts';
import { alert, button, field, form } from '../ui.ts';
import { sight } from '../vendors.ts';
import { windowIn, windowSelect } from '../window.ts';
import { block, card, pad } from './parts.ts';

export const runAt = (id: string | undefined, mode: Mode) => `${hrefOf(id)}?run=${mode}`;
export const which = (id: string | undefined) => html`<input type="hidden" name="bot" value="${id ?? ''}">`;

/**
 * What agents in direct mode can do. It affects the bots in the sandbox too, so it has to be seen before adding one
 * (D-88).
 */
export const RISK = trHtml`Bots in direct mode have no sandbox and no approvals. The agent acts as the operating system user that runs the service: it can read all credentials kept by Team Harness and the task records of every group, and change access. Only admins and authorized members can use it; authorize them under <a href="people">Members</a>.`;

const KEPT = tr`The settings and credentials of both modes are kept, and you can switch back at any time`;
const modeNow = (b: Bot): Mode => (b.settings.direct ? 'direct' : 'sandbox');
/** If the first one has switched modes before, what was entered for the other side is put back (D-78). */
const before = (w: Web, b: Bot, mode: Mode) => (!b.id && mode !== modeNow(b) ? kept(w, mode) : undefined);

/** When a network line is set up, lets this bot turn it on or off together with switching modes (D-89). */
function lineField(w: Web, keep: Record<string, string>, preferOn: boolean): Html | '' {
  const line = settingsOf(w)?.line;
  if (!line) return '';
  const on = keep.useLine ? keep.useLine === '1' : preferOn;
  return html`<input type="hidden" name="line_set" value="1"><div class="f"><label class="tick"><input type="checkbox" name="useLine" value="1"${on && html` checked`}><span>${tr`Reach the model through the network line`}</span></label><span class="hint">${tr`Exit ${line.exit.ip} (${line.exit.region}). If unchecked, model requests leave directly from this machine.`}</span></div>`;
}

const lineIn = (f: Form): Pick<RunSettings, 'useLine'> =>
  f.get('line_set') ? { useLine: f.get('useLine') === '1' } : {};
const lineKeep = (f: Form): Record<string, string> =>
  f.get('line_set') ? { useLine: f.get('useLine') === '1' ? '1' : '0' } : {};

function boxForm(w: Web, b: Bot, v: Visit): Html {
  if (!machineFine(w, true)) {
    return alert(
      'warn',
      tr`This machine cannot run the sandbox yet. `,
      html`<a class="btn quiet mini" href="status">${tr`Show the checks`}</a>`,
    );
  }
  const old = before(w, b, 'sandbox');
  const current = runOf(w, b.id).model ?? old?.model;
  const agent = b.settings.agent;
  const ask = { who: hrefOf(b.id), current, at: `${runAt(b.id, 'sandbox')}&` };
  const { pick, fields } = keyFields(w, ask, v);
  return html`${pick}
${form(
  'bot-sandbox',
  tr`Verifying, up to 1 minute`,
  which(b.id),
  boxedSelect(agent, v.keep.agent || (whyDirect(agent) && old ? (old.agent ?? 'claude-code') : undefined)),
  fields,
  effortSelect({ agents: BOXED_AGENTS, now: v.keep.effort ?? current?.effort }),
  windowSelect(v.keep.context ?? current?.context),
  lineField(w, v.keep, b.settings.line !== undefined),
  html`<div class="end">${trHtml`${button(tr`Verify and save`)}<a class="btn quiet" href="${hrefOf(b.id)}">Cancel</a>`}</div>`,
)}`;
}

function directForm(w: Web, b: Bot, v: Visit): Html {
  const { keep } = v;
  const old = before(w, b, 'direct');
  const own = b.settings.direct ?? old?.direct;
  const was = b.settings.direct ? b.settings.agent : (old?.agent ?? b.settings.agent);
  const all = accountsOf(w);
  const agent = agentNow(v, was);
  // With another agent, the previous account and model no longer apply.
  const same = own && agent === (was ?? 'claude-code') ? own : undefined;
  const account = keep.account || v.q.get('account') || loginNow(all, agent, same);
  const dir = keep.dir ?? own?.dir;
  // When switching from sandbox mode to direct mode with an account that uses the network line, turn it on by default.
  const preferLine =
    b.settings.line !== undefined ||
    (!b.settings.direct &&
      LOGIN_OF[agent] !== undefined &&
      (account === NEW || (account !== MACHINE && loginLine(w.state, account) !== undefined)));
  return html`${agentTiles(`${runAt(b.id, 'direct')}&`, agent)}
${form(
  'bot-direct',
  tr`Verifying, up to 3 minutes`,
  which(b.id),
  loginSelect(all, agent, account),
  html`<p class="soft small" style="margin-top:6px">${trHtml`Several bots can share an account or each use their own; manage them under <a href="accounts">Model accounts</a>. After a change to another Claude account, existing threads continue their conversation.`}</p>`,
  field('model', tr`Model name (optional)`, {
    value: keep.model ?? same?.model,
    placeholder: tr`Leave empty to use the agent's own settings`,
  }),
  effortSelect({ agents: [agent], now: keep.effort ?? same?.effort }),
  windowSelect(keep.context ?? same?.context),
  dir !== undefined &&
    field('dir', tr`Working directory`, {
      value: dir,
      hint: tr`All threads share this directory now. If you clear it, each thread uses a directory of its own with the connected repositories ready in it.`,
    }),
  lineField(w, keep, preferLine),
  html`<div class="end">${trHtml`${button(b.settings.direct ? tr`Verify and save` : tr`Accept the risk and save`)}<a class="btn quiet" href="${hrefOf(b.id)}">Cancel</a>`}</div>`,
)}`;
}

/** A sign-in waiting for its authorization code. */
function loginCard(w: Web, b: Bot): Html | undefined {
  const job = w.botRun?.id === b.id ? w.botRun : undefined;
  const account = job?.run.direct?.account;
  const login = job && account && waitingLogin(w, account, trialOf(w, b.id, job.run, job.add));
  return login ? signIn(login, 'bot-login-code', 'bot-login-cancel') : undefined;
}

/** Signing in, or the address says what to change to: the whole page shows only that. */
export function doing(w: Web, b: Bot, v: Visit): { title: string; body: Html } | undefined {
  const login = loginCard(w, b);
  if (login) return { title: tr`Sign in to an account`, body: login };
  const mode = v.q.get('run');
  if (mode !== 'direct' && mode !== 'sandbox') return undefined;
  const now = modeNow(b);
  const body = mode === 'direct' ? directForm(w, b, v) : boxForm(w, b, v);
  if (mode === now) {
    const title = mode === 'direct' ? tr`Change the agent and account` : tr`Change the API key and model`;
    return { title, body: block(pad(body)) };
  }
  const risk = mode === 'direct' && alert('warn', trHtml`<b>Confirm the risk before enabling it.</b> ${RISK}`);
  return {
    title: tr`Change to ${MODES[mode]}`,
    body: html`${card(tr`What changes`, effects(w, mode, b), !b.id && html`<span class="soft">${KEPT}</span>`)}${mode === 'direct' && lineLink(w, true, b)}${block(pad(risk, body))}`,
  };
}

const saveBox: Act = async (w, f) => {
  const b = anyIn(w, f);
  if (!b) return GONE;
  const keep = { ...f.keep(...KEY_KEEP, 'agent'), ...lineKeep(f) };
  const again = (bad: string): Reply => ({
    go: runAt(b.id, 'sandbox'),
    bad: tr`The settings were not saved. ${bad}`,
    keep,
  });
  if (!machineFine(w, true)) return again(tr`The check of the sandbox environment on this machine did not pass.`);
  const picked = keyIn(w, f, hrefOf(b.id));
  if ('bad' in picked) return again(picked.bad);
  const { model, add, key } = picked;
  let agent: AgentKind;
  try {
    agent = boxedIn(f);
  } catch (e) {
    return again((e as Error).message);
  }
  const r = await tryRun(w, b.id, { agent, model, ...lineIn(f) }, { add, key });
  if ('bad' in r) return again(r.bad);
  w.key = undefined;
  return { go: hrefOf(b.id), good: tr`${moved(b, 'sandbox')}The model ${model.name} is verified. ${sight(r.images)}` };
};

const moved = (b: Bot, to: Mode) => (modeNow(b) === to ? '' : tr`Switched to ${MODES[to]}. `);

/**
 * Switches to this way of running in direct mode. If the account is not signed in yet, signs in first; the
 * configuration is only written once signed in and verified. If it fails, keep holds what was entered.
 */
export async function goDirect(w: Web, b: Bot, run: RunSettings, add: Accounts, keep?: Reply['keep']): Promise<Reply> {
  const account = run.direct?.account;
  const trial = trialOf(w, b.id, run, add);
  if (account && !(await ownAccount(w.state, account, trial))) {
    await beginLogin(w, account, trial);
    w.botRun = { id: b.id, run, add };
    return { go: hrefOf(b.id) };
  }
  const r = await tryRun(w, b.id, run, { add });
  if ('bad' in r)
    return { ...(keep ? { go: runAt(b.id, 'direct'), keep } : {}), bad: tr`The settings were not saved. ${r.bad}` };
  w.botRun = undefined;
  return { ...(keep ? { go: hrefOf(b.id) } : {}), good: tr`${moved(b, 'direct')}The agent is verified.` };
}

/** The settings that do not depend on the account are kept. */
export const keptDirect = ({ settings: { direct } }: Pick<Bot, 'settings'>): DirectRun => ({
  ...(direct?.dir ? { dir: direct.dir } : {}),
  ...lasting(direct),
});

const saveDirect: Act = async (w, f) => {
  const b = anyIn(w, f);
  if (!b) return GONE;
  const agent = f.get('agent') as AgentKind;
  const [model, dir] = [f.get('model'), f.get('dir')];
  const old = b.settings.direct ?? before(w, b, 'direct')?.direct;
  try {
    const { account, add } = loginIn(w, agent, f.get('account'));
    const direct = {
      ...{ ...(dir ? { dir } : {}), ...lasting(old) },
      ...{ ...(model ? { model } : {}), ...effortIn(f), ...windowIn(f), ...(account ? { account } : {}) },
      ...keptSpares(b.settings, agent, account),
    };
    const keep = {
      ...f.keep('agent', 'model', 'effort', 'context', 'dir'),
      account: account ?? MACHINE,
      ...lineKeep(f),
    };
    return await goDirect(w, b, { agent, direct, ...lineIn(f) }, add, keep);
  } catch (e) {
    return {
      go: runAt(b.id, 'direct'),
      bad: (e as Error).message,
      keep: { ...f.keep('agent', 'account', 'model', 'effort', 'context', 'dir'), ...lineKeep(f) },
    };
  }
};

/** Uses this API key; the model and the rest stay the same. */
export const withKey = ({ images: _, ...model }: ModelSettings, account: string): ModelSettings => ({
  ...model,
  account,
});

/**
 * Uses this login, or this machine's if there is none; the backup accounts change with it (D-105), the rest stays the
 * same.
 */
export function withLogin(run: RunSettings, agent: AgentKind, account: string | undefined): RunSettings {
  const { account: _, spares: _s, autoSwitch: _a, ...own } = run.direct ?? {};
  return { ...run, direct: { ...own, ...(account ? { account } : {}), ...keptSpares(run, agent, account) } };
}

export const runActs: Record<string, Act> = {
  'bot-sandbox': saveBox,
  'bot-direct': saveDirect,
  'bot-login-code': async (w, f) => {
    const job = w.botRun;
    const b = job && anyOf(w, job.id);
    const account = job?.run.direct?.account;
    if (!b || !account) return GONE;
    const { run, add } = job;
    const go = hrefOf(b.id);
    const bad = await handIn(w, f.get('code'), { account, add, using: trialOf(w, b.id, run, add) });
    return bad === undefined ? { ...(await goDirect(w, b, run, add)), go } : { go, bad };
  },
  'bot-login-cancel': (w) => {
    const job = w.botRun;
    dropLogin(w);
    w.botRun = undefined;
    return { go: job ? hrefOf(job.id) : 'bots' };
  },
};
