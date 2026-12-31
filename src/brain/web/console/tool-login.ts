// Signing in to a tool (D-97): first says which account to use, then goes to the other side's page; back from there it
// reads who signed in, and saves only after an admin confirms.
// Until then everything is only in memory: with the wrong account, canceling revokes it and nothing remains.
import type { GroupKey, ToolLogin } from '../../../contracts/index.ts';
import { createToolRunner } from '../../../executor/index.ts';
import { tr } from '../../../lang/index.ts';
import {
  BUILTINS,
  finishLogin,
  isBack,
  type Level,
  type LoginStart,
  Runs,
  revokeLogin,
  signInOf,
  startLogin,
  type Tool,
  ToolStore,
} from '../../../tools/index.ts';
import { cliUser } from '../../state.ts';
import { ToolAdmin } from '../../tool-admin.ts';
import { loginProblem, NOT_REVOKED, ToolLogins } from '../../tool-logins.ts';
import type { Act, Reply, Screen, View, Web } from '../context.ts';
import { type Html, html, trHtml, when } from '../html.ts';
import { alert, press } from '../ui.ts';
import { rich } from './connector-form.ts';
import { allowAll } from './group-pick.ts';
import { card, facts, pad } from './parts.ts';

export interface ToolSigning {
  tool: Tool;
  /** Who a newly added tool is for; missing when signing in again for an existing one. */
  fresh?: { level: Level; groups: GroupKey[] };
  /** Gone to the other side and not back yet; valid only once. */
  start?: LoginStart | undefined;
  /** Signed in and waiting for the admin to confirm. */
  login?: ToolLogin;
  problem?: string;
}

const PAGE = 'connections/login';
const VOID = tr`This sign-in is no longer valid. Sign in again`;
const vendorOf = (t: Tool) => BUILTINS[t.use ?? '']?.vendor ?? new URL(urlOf(t)).hostname;
const urlOf = (t: Tool) => (t.mcp && 'url' in t.mcp ? t.mcp.url : 'https://-');
/** Where to go back to when not signing in. */
const homeOf = ({ tool, fresh }: ToolSigning) => (fresh ? `tools/add/${tool.use}` : `tools/${tool.name}`);

/**
 * Asks the other side where to sign in and registers; if that works, goes to the explanation, otherwise the previous
 * one stays. origin is the address the admin opened the console with, which it comes back to.
 */
export async function beginLogin(w: Web, tool: Tool, origin: string, fresh?: ToolSigning['fresh']): Promise<Reply> {
  const start = await startLogin(tool, `${origin}/back/login`);
  await drop(w);
  w.signing = { tool, start, ...(fresh ? { fresh } : {}) };
  return { go: PAGE };
}

/** Discards the unconfirmed one and tells the other side to revoke it. */
async function drop(w: Web): Promise<boolean> {
  const { login } = w.signing ?? {};
  w.signing = undefined;
  return login ? revokeLogin(login) : true;
}

const cancel = press('tool-login-cancel', tr`Cancel`, { kind: 'quiet', busy: tr`Canceling` });

export const signingPage: View = (w): Screen | undefined => {
  const s = w.signing;
  if (!s) return undefined;
  const { tool: t, start, login, problem } = s;
  const vendor = vendorOf(t);
  const frame = {
    at: 'connections',
    up: (s.fresh ? ['connections/add', tr`Add a tool`] : [homeOf(s), t.name]) as [string, string],
  };
  if (!login) {
    const about = BUILTINS[t.use ?? '']?.login;
    // Coming straight from the page for adding, the preparation steps have been read already.
    const steps = s.fresh
      ? []
      : (about?.prepare ?? [
          tr`Prepare an account made for the team, not a personal one, and grant it only what is needed.`,
        ]);
    return {
      ...frame,
      title: tr`Sign in to ${vendor}`,
      lead: tr`Agents will act as this account. After signing in, the account is shown, and it is only enabled once you confirm.`,
      body: html`${!s.fresh && about?.caution !== undefined && alert('warn', about.caution)}${card(
        tr`Before you sign in`,
        pad(
          html`<ol class="steps">${steps.map((x) => html`<li>${rich(x)}</li>`)}<li>${tr`The browser may already be signed in with a personal account. Switch to the team's account first, or copy the address of this page into a private window.`}</li><li>${trHtml`Sign in and agree on the page of ${vendor}; you come back here automatically.`}</li></ol>
<div class="end">${cancel}${start ? html`<a class="btn" href="${start.url}" rel="noreferrer">${trHtml`Go to ${vendor} to sign in`}</a>` : press('tool-login-again', tr`Sign in again`, { busy: tr`Connecting` })}</div>`,
        ),
      )}`,
    };
  }
  const had = loginProblem(w.state.secrets.logins, t) ? undefined : w.state.secrets.logins.get(t.name)?.account;
  const who = login.account ?? tr`${vendor} did not say which account it is; make sure it is the team's`;
  return {
    ...frame,
    title: tr`Confirm the account`,
    lead: tr`Once confirmed, agents act as this account, within the scope and approvals set for the tool.`,
    body: html`${problem !== undefined && alert('bad', tr`Cannot read the account: ${problem}`)}${card(
      vendor,
      pad(
        facts([
          [tr`Tool`, t.name],
          [tr`Account`, problem === undefined ? who : '–'],
          ...(had ? [[tr`Previous account`, had] as [string, string]] : []),
          [tr`New sign-in needed`, login.expires ? tr`before ${login.expires}` : tr`the other side did not say when`],
        ]),
        html`<div class="end">${cancel}${problem === undefined ? press('tool-login-save', tr`Confirm and enable`, { busy: tr`Enabling` }) : press('tool-login-look', tr`Retry`, { busy: tr`Reading the account` })}</div>`,
      ),
    )}`,
  };
};

/** Connects once with the new token: whether it works, and who signed in. */
async function look(w: Web, s: ToolSigning): Promise<void> {
  const { login, tool } = s;
  if (!login) return;
  // Cannot be confirmed until it has been read: another open page would see that there is no account yet.
  s.problem = tr`it is being read, try again later`;
  const { who } = signInOf(tool);
  const tokens = { problem: () => undefined, token: async () => login.access };
  const runs = new Runs(createToolRunner(w.state.dataDir, 'cli'), w.state.secrets.forGateway, tokens);
  try {
    await runs.verify(tool);
    if (who) {
      const r = await runs.run(tool, who.action, { input: {}, shown: {} });
      const account = r.ok ? who.read(r.text) : undefined;
      if (!account)
        throw new Error(r.ok ? tr`the answer contains no information about the account` : r.text.slice(0, 300));
      login.account = account;
    }
    delete s.problem;
  } catch (e) {
    s.problem = (e as Error).message;
  }
}

/**
 * The other side comes back with a one-time code. If state does not match, it is ignored (returns undefined) without
 * affecting the one in progress.
 */
export async function backFromLogin(w: Web, q: URLSearchParams): Promise<Reply | undefined> {
  const s = w.signing;
  const start = s?.start;
  if (!s || !start || !isBack(start, q)) return undefined;
  s.start = undefined;
  let login: ToolLogin;
  try {
    login = await finishLogin(s.tool, start, q);
  } catch (e) {
    return { go: PAGE, bad: tr`The sign-in was not completed: ${(e as Error).message}.` };
  }
  // It was canceled on another page or started again while the token was fetched: nobody wants this one, so it must not
  // stay with the other side.
  if (w.signing !== s) {
    await revokeLogin(login);
    return { go: 'connections', bad: tr`${VOID}.` };
  }
  s.login = login;
  await look(w, s);
  return { go: PAGE };
}

/** A block on the page of the tool: who is signed in and until when. */
export function signInCard(w: Web, t: Tool): Html | false {
  if (!t.login) return false;
  const files = w.state.secrets.logins;
  const ready = loginProblem(files, t) === undefined;
  const l = ready ? files.get(t.name) : undefined;
  return card(
    tr`Sign-in`,
    pad(
      l
        ? facts([
            [tr`Account`, l.account ?? tr`not provided`],
            [tr`Signed in at`, when(new Date(l.at).toISOString())],
            [tr`Last renewed`, when(new Date(l.renewed).toISOString())],
            [tr`New sign-in needed`, l.expires ? tr`before ${l.expires}` : tr`the other side did not say when`],
          ])
        : html`<p>${tr`Agents can use this tool only after someone has signed in.`}</p>`,
      html`<div class="end">${press('tool-login', l ? tr`Sign in again` : tr`Sign in`, { kind: l ? 'quiet' : '', busy: tr`Connecting`, with: { name: t.name } })}</div>`,
    ),
  );
}

export const signingActs: Record<string, Act> = {
  'tool-login': async (w, f, origin) => {
    const e = new ToolStore(w.state.db).get(f.get('name'));
    if (!e?.tool.login) return { bad: tr`The tool does not exist, or needs no sign-in.` };
    return beginLogin(w, e.tool, origin);
  },
  'tool-login-again': async (w, _, origin) =>
    w.signing ? beginLogin(w, w.signing.tool, origin, w.signing.fresh) : { go: 'connections', bad: tr`${VOID}.` },
  'tool-login-look': async (w) => {
    if (w.signing) await look(w, w.signing);
    return { go: PAGE };
  },
  'tool-login-cancel': async (w) => {
    const go = w.signing ? homeOf(w.signing) : 'connections';
    return (await drop(w))
      ? { go, good: tr`The sign-in was canceled.` }
      : { go, bad: tr`The sign-in was canceled. ${NOT_REVOKED}` };
  },
  'tool-login-save': async (w) => {
    const s = w.signing;
    if (!s?.login || s.problem !== undefined) return { go: 'connections', bad: tr`${VOID}.` };
    const { db, secrets } = w.state;
    const [{ name }, store, by] = [s.tool, new ToolStore(db), cliUser()];
    const now = store.get(name);
    // During the sign-in the name was taken, or the tool was removed or changed.
    if (s.fresh ? now : now?.tool.digest !== s.tool.digest)
      return { go: PAGE, bad: tr`The tool was changed during the sign-in. Cancel and start again.` };
    if (s.fresh) {
      const admin = new ToolAdmin(db, by);
      admin.enable(s.tool, s.fresh.level);
      allowAll(admin, name, s.fresh.groups);
    }
    await new ToolLogins(db, secrets.logins).save(name, s.login);
    if (!s.fresh) store.signedIn(name, by);
    w.signing = undefined;
    return {
      go: `tools/${name}`,
      good: tr`${s.fresh ? tr`Enabled the tool ${name}` : tr`The sign-in was renewed`}, effective immediately; the admins were notified.`,
    };
  },
};
