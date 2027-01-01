// Signing in to one account separately (D-78, D-92): shows the link of the official program and hands it the
// authorization code, which does not go back into the page and is not recorded.
// Each account signs in on its own (D-90): when choosing a new account it is in direct-step.ts and console/bot-run.ts,
// when managing accounts in console/accounts.ts.
import { type Accounts, LOGIN_NAMES, type LoginType, loginType } from '../../config/index.ts';
import type { SignedIn } from '../../executor/index.ts';
import { LineError } from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { loginLine, type OwnLogin, ownAccount, startOwnLogin, type Using } from '../own-login.ts';
import { forgetPlan } from '../plan.ts';
import { needAgent } from '../repairs.ts';
import { forgetHome, register } from './accounts.ts';
import type { Web } from './context.ts';
import { type Html, html, trHtml } from './html.ts';
import { alert, button, careful, copy, field, form, out, press, row, rows, sheet } from './ui.ts';

/** What differs from provider to provider. */
const ABOUT: Record<LoginType, { agent: string; site: string; terms: Html }> = {
  claude: {
    ...{ agent: 'Claude Code', site: 'Claude' },
    terms: trHtml`Personal subscriptions may only be used by the owner of the account. If several people use it, use an API key; see ${out('https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use', tr`Anthropic's terms`)}.`,
  },
  antigravity: {
    ...{ agent: 'Antigravity', site: 'Google' },
    terms: trHtml`The quota of a personal account may only be used by the owner of the account and must not be shared; see ${out('https://antigravity.google/terms', tr`Google's terms`)}.`,
  },
};

/** What to know when choosing a new account: it does not affect the one on this machine, and who may use it. */
export const aboutLogin = (type: LoginType) =>
  trHtml`${ABOUT[type].agent} signs in to the account and stores it, separately from the login, rules and MCP already on this machine. ${ABOUT[type].terms}`;

/**
 * No longer waits: ends a sign-in that is waiting for its authorization code. If the account is not registered yet, the
 * directory made for it is removed too.
 */
export function dropLogin(w: Web) {
  const old = w.login;
  w.login = undefined;
  if (!old) return;
  old.cancel();
  // It still writes to the directory while exiting, so this waits until it is gone; not removed if the same account is
  // being signed in again.
  const forget = () => w.login?.account !== old.account && forgetHome(w, old.account);
  void old.ended
    .then(forget)
    .catch((e: Error) => console.error(tr`[account] Could not clean up the login directory: ${e.message}`));
}

/** Problems of the line itself are handled under "Network line" and have nothing to do with the login. */
const REPAIR = tr`Check the VPN software, or test and enable it again under "Network line", then sign in again.`;

export async function beginLogin(w: Web, account: string, u?: Using) {
  dropLogin(w);
  // Claude Code comes with the program; Antigravity has to be installed on the machine to sign in.
  if (loginType(account) === 'antigravity') await needAgent('antigravity');
  w.login = await startOwnLogin(w.state, account, u).catch((e: Error) => {
    throw e instanceof LineError ? new Error(tr`${e.message}. ${REPAIR}`) : e;
  });
}

/**
 * A sign-in to this account that is waiting for its authorization code. One from before the network line was changed
 * does not count: it would leave through the old exit.
 */
export function waitingLogin(w: Web, account: string, u?: Using): OwnLogin | undefined {
  if (!w.login?.waiting || w.login.account !== account) return undefined;
  if (JSON.stringify(w.login.line) === JSON.stringify(loginLine(w.state, account, u))) return w.login;
  dropLogin(w);
  return undefined;
}

/**
 * Where they sign in from: our side uses the line, but the browser that opens the link is out of our control, so this
 * has to be mentioned.
 */
const exitNote = (line: OwnLogin['line'], site: string) =>
  line
    ? alert(
        'warn',
        trHtml`Open the sign-in link in a browser whose exit is also <b>${line.exit.ip}</b> (${line.exit.region}). The sign-in request of Team Harness goes through the network line, but the browser uses its own network, and ${site} sees the address of that network.`,
      )
    : html`<p class="soft small">${trHtml`No network line is enabled, so the sign-in request leaves directly from this machine. To use a particular VPN or ISP exit, <a href="guide/line?with=direct">set up the network line</a> before signing in.`}</p>`;

/** finish and cancel are the buttons for submitting the authorization code and for not signing in. */
export const signIn = ({ url, line, account }: OwnLogin, finish: string, cancel: string): Html =>
  sheet(
    html`<h2>${trHtml`Sign in to the ${LOGIN_NAMES[loginType(account)]}`}</h2>${exitNote(line, ABOUT[loginType(account)].site)}<ol class="steps"><li>${trHtml`Copy the sign-in link, open it in a browser ${line ? tr`as described above` : tr`on any device`} and confirm the authorization, then copy the authorization code shown on the page.`}${copy(url)}<div class="end">${out(url, tr`Open in this browser`, 'btn quiet')}</div></li>
<li>${form(
      finish,
      tr`Signing in and verifying, up to 3 minutes`,
      field('code', tr`Authorization code`, {
        secret: true,
        required: true,
        placeholder: tr`Paste the authorization code`,
      }),
      html`<div class="end">${button(tr`Complete the sign-in`)}</div>`,
    )}</li></ol>`,
    html`<div class="end">${press(cancel, tr`Cancel`, { kind: 'quiet' })}</div>`,
  );

interface Handing {
  account: string;
  /**
   * An account registered as soon as it is signed in: if the bot cannot be verified afterwards, there is no need to
   * sign in once more.
   */
  add?: Accounts | undefined;
  using?: Using;
}

/**
 * Hands the authorization code to the official program. undefined if signed in, otherwise what to tell people; a link
 * that was used is already replaced by a new one.
 */
export async function handIn(w: Web, code: string, { account, add, using }: Handing): Promise<string | undefined> {
  const login = waitingLogin(w, account, using);
  if (!login) {
    await beginLogin(w, account, using);
    return tr`The sign-in link has expired. There is a new link now; please sign in again.`;
  }
  let warned: string | undefined;
  try {
    warned = await login.finish(code);
  } catch (e) {
    const { message } = e as Error;
    // With a wrong format or a line that is down the process is still waiting and the link stays valid; a submitted
    // authorization code can only be used once, so it takes a new link.
    if (login.waiting) return e instanceof LineError ? tr`${message}. ${REPAIR}` : message;
    await beginLogin(w, account, using);
    return tr`The sign-in did not work. There is a new link now; please sign in again. ${ABOUT[loginType(account)].agent} returned: ${message}`;
  }
  w.login = undefined;
  if (add) register(w, add);
  // Someone else may have signed in.
  forgetPlan(w.state.db, account);
  return warned;
}

const PLANS: Record<string, string> = {
  pro: 'Pro',
  max: 'Max',
  ultra: 'Ultra',
  team: 'Team',
  enterprise: 'Enterprise',
};

const describe = (a: SignedIn) =>
  [
    a.plan && (PLANS[a.plan] ?? a.plan),
    a.organization,
    a.expires && tr`Signed in until ${a.expires.toLocaleDateString('sv-SE')}`,
  ]
    .filter(Boolean)
    .join(tr`; `);

type Press = [action: string, more?: Record<string, string>];

/**
 * How the account is doing: whether it is signed in, and how to sign in again and out. login and logout say what the
 * two buttons do; margin leaves space around the part for signing out.
 */
export async function accountRows(
  w: Web,
  account: string,
  on: { login: Press; logout: Press; margin?: (x: Html) => Html },
  u?: Using,
): Promise<Html> {
  const act = ([action, more = {}]: Press, label: string, kind: string, busy: string) =>
    press(action, label, { kind, busy, with: more });
  const login = (label: string, kind: string) => act(on.login, label, kind, tr`Getting the sign-in link`);
  let a: SignedIn | undefined;
  try {
    a = await ownAccount(w.state, account, u);
  } catch (e) {
    // Signing in again would not help, and could not get through either.
    if (e instanceof LineError) return rows([row({ lamp: 'bad', title: e.message })]);
    return rows([row({ lamp: 'bad', title: (e as Error).message, action: login(tr`Sign in again`, 'quiet mini') })]);
  }
  if (!a) return rows([row({ lamp: 'wait', title: tr`Not signed in`, action: login(tr`Sign in`, 'mini') })]);
  return html`${rows([
    row({
      lamp: 'ok',
      title: a.email ?? tr`Signed in`,
      note: describe(a),
      action: login(tr`Sign in again`, 'quiet mini'),
    }),
  ])}${(on.margin ?? ((x) => x))(
    careful(
      tr`Sign out`,
      tr`After signing out, bots that use this account cannot do tasks until it is signed in again. Settings and conversation records are kept.`,
      act(on.logout, tr`Sign out`, 'no mini', tr`Signing out`),
    ),
  )}`;
}
