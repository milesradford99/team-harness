// Direct mode in the second step: which agent to use, with the login on this machine or a separately signed-in account
// (D-78, D-92).
// The official program does the sign-in; this only shows its link and hands it the authorization code, which never goes
// back into the page and is not recorded.
// While sandbox mode is in use, what is entered goes into a draft first and is only switched to once verified
// (mode-step.ts).
import { type AgentKind, firstBot, LOGIN_NAMES, loginType } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { checkDirect, isDirect } from '../direct.ts';
import { ownAccount, ownLogout, type Using } from '../own-login.ts';
import { reasonOf, settled } from '../repairs.ts';
import { agentNow, agentTiles, loginIn, loginNow, loginSelect, MACHINE } from './account-form.ts';
import { accountsOf } from './accounts.ts';
import { type Act, change, mark, marks, type Reply, settingsOf, type Visit, type Web } from './context.ts';
import { after } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { lineLink } from './line-step.ts';
import { accountRows, beginLogin, dropLogin, handIn, signIn, waitingLogin } from './login.ts';
import {
  canSwitch,
  commitDraft,
  dropDraft,
  forgetDraftLogin,
  MODES,
  modeOf,
  planned,
  startDraft,
  switching,
  switchingNote,
  switchSheet,
} from './mode-step.ts';
import { modelSheet } from './model-choice.ts';
import { keptSpares, lasting } from './spares.ts';
import { aside, button, field, form, head, next, sheet } from './ui.ts';

const HERE = 'guide/model?with=direct';

/** Connects with the settings as filled in, saved or not. */
function using(w: Web): Using {
  const s = planned(w);
  return { settings: s && firstBot(s).settings, password: w.draft?.line?.password };
}
/** The account of the settings as filled in. */
const accountIn = (w: Web) => planned(w)?.direct?.account;

const accountSheet = async (w: Web, account: string) =>
  sheet(
    html`<h2>${LOGIN_NAMES[loginType(account)]}</h2>`,
    await accountRows(w, account, { login: ['own-login'], logout: ['own-logout'] }, using(w)),
  );

/**
 * Choosing the agent and login. New installations sign in separately by default; those already using this machine's
 * login keep it.
 */
function choice(w: Web, v: Visit, ok: boolean): [tiles: Html, login: Html] {
  const s = planned(w);
  const agent = agentNow(v, s?.agent ?? w.fresh.agent);
  const same = agent === (s?.agent ?? 'claude-code') && (s?.direct?.account || ok);
  const how = v.keep.account ?? loginNow(accountsOf(w), agent, same ? s?.direct : undefined);
  return [agentTiles(`${HERE}&`, agent), loginSelect(accountsOf(w), agent, how)];
}

export async function directPage(w: Web, v: Visit): Promise<Html> {
  const { keep } = v;
  const title = head(
    tr`Direct mode`,
    tr`Runs the agent directly on this machine without a sandbox and approvals. The team's repositories, tools and connected systems are the same as in sandbox mode.`,
  );
  const note = switching(w) && switchingNote();
  // During a sign-in only that is shown; canceling goes back to the settings.
  const account = accountIn(w);
  const login = account && waitingLogin(w, account, using(w));
  if (login) return html`${title}${note}${signIn(login, 'own-code', 'own-cancel')}`;
  if (canSwitch(w, 'direct') && !w.draft) return html`${title}${switchSheet(w, 'direct')}`;
  const s = planned(w);
  const ok = !!s?.direct && !w.draft && marks(w).has('model-ok');
  const [tiles, logins] = choice(w, v, ok);
  return html`${title}${note}
${account && (await accountSheet(w, account))}
${!w.draft && (ok || s?.direct?.model) && modelSheet()}
${sheet(html`<h2>${tr`Confirm the risk before enabling it`}</h2><p>${trHtml`Direct mode has no sandbox and no approvals. Authorized members can have the agent do <b>anything the current operating system user is allowed to do</b>, including reading files and credentials. It is only suitable for one person or a small team that trusts each other completely.`}</p><p class="soft small">${tr`You can switch to sandbox mode at any time; the settings and credentials of both are kept.`}</p>`)}
${lineLink(w, true)}
${tiles}
${sheet(
  form(
    'direct-save',
    tr`Verifying, up to 3 minutes`,
    logins,
    (keep.dir ?? s?.direct?.dir) &&
      field('dir', tr`Working directory`, {
        value: keep.dir ?? s?.direct?.dir,
        hint: tr`All threads share this directory now. If you clear it, each thread uses a directory of its own with the connected repositories ready in it.`,
      }),
    html`<div class="end">${button(ok ? tr`Verify again` : tr`Accept the risk and continue`)}</div>`,
  ),
)}${ok ? next(after(w, 'model'), tr`Next`) : ''}${!note && aside(html`<a href="guide/model?with=anthropic">${tr`Use sandbox mode instead (recommended)`}</a>`)}`;
}

/**
 * Really has it answer something; the step is only done once that passes, and only then is a draft written to the
 * configuration.
 */
async function verify(w: Web, passed: string): Promise<Reply> {
  const all = planned(w);
  const s = all && firstBot(all).settings;
  const bad =
    s && isDirect(s)
      ? (await settled(() => checkDirect(w.state, s, { password: using(w).password }))).find((c) => c.level === 'fail')
      : undefined;
  if (bad) {
    const { agent = '', direct } = s ?? {};
    // If direct mode was already in use and it fails, the previous settings stay and what was entered goes back into
    // the form; when switching, the draft is kept for further changes.
    if (!switching(w)) w.draft = undefined;
    return {
      ...{ bad: reasonOf(bad), go: HERE },
      keep: { agent, dir: direct?.dir ?? '', account: direct?.account ?? MACHINE },
    };
  }
  const moved = switching(w);
  commitDraft(w);
  mark(w, 'model-ok', String(Date.now()));
  return { go: after(w, 'model'), good: moved ? tr`${passed} Switched to ${MODES.direct}.` : passed };
}

const save: Act = async (w, f) => {
  const agent = f.get('agent') as AgentKind;
  const bad = (e: unknown): Reply => ({
    ...{ bad: (e as Error).message, go: HERE },
    keep: f.keep('agent', 'dir', 'account'),
  });
  const old = planned(w);
  const dir = f.get('dir');
  // Another agent writes the model and thinking effort differently, so the context window is chosen again too.
  const { model, effort, context } = ((old?.agent ?? 'claude-code') === agent && old?.direct) || {};
  try {
    const { account, add } = loginIn(w, agent, f.get('account'));
    const direct = {
      ...(dir ? { dir } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(context ? { context } : {}),
      ...(account ? { account } : {}),
      ...lasting(old?.direct),
      ...(old ? keptSpares(old, agent, account) : {}),
    };
    dropLogin(w);
    // What is in use stays. A first installation has nothing in use, so it is saved right away and can be continued
    // after closing the page.
    if (modeOf(w) === 'sandbox') startDraft(w, { agent, direct }, add);
    else {
      const accounts = { ...accountsOf(w), ...add };
      const known = Object.keys(accounts).length > 0;
      change(w, { model: undefined, agent, direct, accounts: known ? accounts : undefined });
      mark(w, 'model-ok', undefined);
    }
    if (account && !(await ownAccount(w.state, account, using(w)))) {
      await beginLogin(w, account, using(w));
      return { go: HERE };
    }
  } catch (e) {
    return bad(e);
  }
  return verify(w, tr`The agent is verified.`);
};

const finish: Act = async (w, f) => {
  const account = accountIn(w);
  if (!account) return NOT_OWN;
  const bad = await handIn(w, f.get('code'), { account, add: w.draft?.add, using: using(w) });
  return bad === undefined
    ? verify(w, tr`Signed in to the ${LOGIN_NAMES[loginType(account)]} and verified the agent.`)
    : { bad, go: HERE };
};

const NOT_OWN = { bad: tr`It does not use a separately signed-in account right now.`, go: HERE };

export const directActs: Record<string, Act> = {
  'direct-save': save,
  'own-login': async (w) => {
    const account = accountIn(w);
    if (!account) return NOT_OWN;
    await beginLogin(w, account, using(w));
    return { go: HERE };
  },
  'own-code': finish,
  'own-cancel': (w) => {
    dropLogin(w);
    // Canceled halfway through: direct mode in use did not change; when switching, choose another account and continue.
    if (switching(w)) forgetDraftLogin(w);
    else dropDraft(w);
    return { go: HERE };
  },
  'own-logout': async (w) => {
    const account = accountIn(w);
    if (!account) return NOT_OWN;
    dropLogin(w);
    await ownLogout(w.state, account, using(w));
    // If sandbox mode or another login is in use, signing out does not affect it.
    if (settingsOf(w)?.direct?.account === account) mark(w, 'model-ok', undefined);
    return { good: tr`Signed out of the ${LOGIN_NAMES[loginType(account)]}.`, go: HERE };
  },
};
