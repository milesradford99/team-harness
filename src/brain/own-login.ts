// Accounts signed in separately (D-78, D-92): sign in, look at the account, sign out; Claude Code can also be run in
// the terminal. With a network line enabled everything leaves through the splitter (D-77),
// and if the line is down it reports an error instead of using this machine's own network.
// There can be several accounts (D-90), so every step says which one it is.
import {
  type Accounts,
  type Check,
  everyBot,
  firstBot,
  type LineSettings,
  LOGIN_NAMES,
  loginType,
  type OwnSettings,
  readSettings,
  usesAccount,
} from '../config/index.ts';
import { accountHome, LOGINS, type PendingLogin, runOwnClaude, type SignedIn } from '../executor/index.ts';
import { LineError } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import type { DirectSettings } from './direct.ts';
import { openSplit, type Split } from './direct-line.ts';
import { DEFAULT_DATA_DIR, type State } from './state.ts';

const WHO = 'own';

export const claudeAccounts = (all: Accounts = {}): [id: string, name: string][] =>
  Object.entries(all).flatMap(([id, a]) => (a.type === 'claude' ? [[id, a.name]] : []));

/** The command that uses this account in the terminal. With only one account it need not be named. */
export function ownClaudeCommand(dataDir: string, account: string): string {
  const many = claudeAccounts(readSettings(dataDir)?.accounts).some(([id]) => id !== account);
  return [
    'team-harness',
    ...(dataDir === DEFAULT_DATA_DIR ? [] : [`--data-dir '${dataDir}'`]),
    ...(many ? [`--account ${account}`] : []),
    'claude',
  ].join(' ');
}

/** Which account the command line names, by name or number; if none is given, the only one there is. */
function pick(dataDir: string, asked: string | undefined): string {
  const all = claudeAccounts(readSettings(dataDir)?.accounts);
  const names = all.map(([, name]) => name).join(tr`, `);
  if (asked !== undefined) {
    const found = all.find(([id, name]) => id === asked || name === asked);
    if (!found)
      throw new Error(
        tr`The Claude account "${asked}" does not exist. ${names ? tr`Available accounts: ${names}.` : ''}`,
      );
    return found[0];
  }
  if (all.length > 1)
    throw new Error(tr`There are several Claude accounts: ${names}. Choose one with --account <name> before claude.`);
  return all[0]?.[0] ?? 'claude';
}

/**
 * Which configuration to connect with: what is being filled in on the web page and not saved yet, where password is the
 * ISP password not saved yet. If not given, the saved one.
 */
export interface Using {
  settings?: OwnSettings | undefined;
  password?: string | undefined;
}

/**
 * Which bot's line to sign in through. A given configuration decides; otherwise the bots using this account do: if
 * several share it and one uses a line, it goes through the line.
 * If no bot uses it yet and a line is configured, it goes through the line (D-89).
 */
function mine({ dataDir }: State, account: string, u?: Using): OwnSettings | undefined {
  const saved = readSettings(dataDir);
  const own = saved ? everyBot(saved).filter((b) => usesAccount(b.settings, account)) : [];
  const user = own.find((b) => b.settings.line) ?? own[0];
  const line = u?.settings?.line ?? user?.settings.line;
  if (u?.settings) return { ...u.settings, ...(line ? { line } : {}) };
  if (!saved) return undefined;
  return user?.settings ?? { ...firstBot(saved).settings, ...(saved.line ? { line: saved.line } : {}) };
}
/** The line used for signing in. */
export const loginLine = (state: State, account: string, u?: Using): LineSettings | undefined =>
  mine(state, account, u)?.line;

/**
 * Opens the splitter if a line is enabled; undefined if not. everything: ignores domains and sends everything through
 * the line.
 */
async function openOwn(state: State, account: string, everything: boolean, u?: Using): Promise<Split | undefined> {
  const settings = mine(state, account, u);
  if (!settings?.line) return undefined;
  const { model: _, ...rest } = settings;
  const own = { ...rest, direct: { ...settings.direct, account } } satisfies DirectSettings;
  return openSplit(state, own, settings.line, { everything, password: u?.password });
}

/**
 * For looking at the account and signing out: if the line is down no request gets out, but the login state on this
 * machine can still be seen and removed.
 */
async function through<T>(
  state: State,
  account: string,
  u: Using | undefined,
  use: (o: { home: string; proxy?: string }, trouble: () => Error | undefined) => Promise<T>,
) {
  const split = await openOwn(state, account, true, u);
  try {
    const at = { home: accountHome(state.dataDir, account), ...(split ? { proxy: split.splitter.url(WHO) } : {}) };
    return await use(at, () => split?.splitter.trouble(WHO));
  } finally {
    split?.close();
  }
}

/**
 * undefined if it is not signed in. Antigravity says so too when it cannot reach Google to renew the login, so if the
 * line is down that is the error.
 */
export const ownAccount = (state: State, account: string, u?: Using): Promise<SignedIn | undefined> =>
  through(state, account, u, async (o, trouble) => {
    const failed = (e?: unknown) => {
      const why = trouble() ?? e;
      if (why) throw why;
      return undefined;
    };
    return (await LOGINS[loginType(account)].account(o).catch(failed)) ?? failed();
  });
export const ownLogout = (state: State, account: string, u?: Using): Promise<void> =>
  through(state, account, u, LOGINS[loginType(account)].logout);

/**
 * With a line enabled it asks through the line and reports an error if that is down: the official program answers with
 * a result up to a minute old, which would look like a fresh one.
 */
export async function throughOwn<T>(
  state: State,
  account: string,
  use: (o: { home: string; proxy?: string }) => Promise<T>,
): Promise<T> {
  const split = await openOwn(state, account, true);
  try {
    await split?.guard.ready();
    return await use({
      home: accountHome(state.dataDir, account),
      ...(split ? { proxy: split.splitter.url(WHO) } : {}),
    });
  } catch (e) {
    throw split?.problem() ?? e;
  } finally {
    split?.close();
  }
}

const BYPASS = tr`The sign-in request did not go through the network line; settings imposed by an organization may name another proxy. Check this and sign in again`;

export interface OwnLogin extends Pick<PendingLogin, 'url' | 'waiting' | 'cancel' | 'ended'> {
  /** Which account is being signed in. */
  account: string;
  /** The line used when the sign-in started. If the line changes, this sign-in cannot go on. */
  line: LineSettings | undefined;
  /**
   * Submits the authorization code. Throws if the sign-in failed; if it succeeded but not through the line, returns a
   * warning.
   */
  finish(code: string): Promise<string | undefined>;
}

export async function startOwnLogin(state: State, account: string, u?: Using): Promise<OwnLogin> {
  const line = loginLine(state, account, u);
  const split = await openOwn(state, account, true, u);
  try {
    await split?.guard.ready();
    const login = await LOGINS[loginType(account)].start({
      home: accountHome(state.dataDir, account),
      ...(split ? { proxy: split.splitter.url(WHO) } : {}),
    });
    void login.ended.then(() => split?.close());
    return {
      url: login.url,
      get waiting() {
        return login.waiting;
      },
      account,
      line,
      cancel: login.cancel,
      ended: login.ended,
      async finish(code) {
        // The authorization code can only be used once, so look at the line again before submitting it.
        await split?.guard.check();
        await split?.guard.ready();
        try {
          await login.finish(code);
        } catch (e) {
          throw split?.problem() ?? e;
        }
        return split && !split.splitter.used(WHO) ? tr`${BYPASS}.` : undefined;
      },
    };
  } catch (e) {
    split?.close();
    throw e;
  }
}

/** Runs it directly in the terminal with the arguments unchanged and returns the exit code. */
export async function runOwn(state: State, args: string[], asked?: string): Promise<number> {
  const account = pick(state.dataDir, asked);
  const split = await openOwn(state, account, args[0] === 'auth');
  try {
    if (split && args.some((a) => /^--settings(=|$)/.test(a))) {
      throw new Error(
        tr`--settings cannot be used while a network line is enabled, because it replaces the proxy settings of the line.`,
      );
    }
    await split?.guard.ready();
    const code = await runOwnClaude(
      { home: accountHome(state.dataDir, account), ...(split ? { proxy: split.splitter.url(WHO) } : {}) },
      args,
    );
    if (split && code === 0 && args[0] === 'auth' && args[1] === 'login' && !split.splitter.used(WHO)) {
      throw new Error(tr`${BYPASS}.`);
    }
    return code;
  } finally {
    split?.close();
  }
}

/** Reminders start this long before the login expires, as with the official command. */
const EXPIRING_MS = 10 * 24 * 3600_000;

/** Self-check: signed in or not, and about to expire or not. */
export async function checkLogin(state: State, account: string, u?: Using): Promise<Check> {
  const type = loginType(account);
  const name = LOGIN_NAMES[type];
  const typed =
    type === 'claude' ? tr`, or run ${ownClaudeCommand(state.dataDir, account)} auth login in the terminal` : '';
  const handle = {
    fix: tr`Run team-harness and sign in under "Model accounts"${typed}`,
    at: 'account',
    who: account,
  } as const;
  try {
    const a = await ownAccount(state, account, u);
    if (!a) return { level: 'fail', text: tr`Not signed in to ${name}`, ...handle };
    const who = a.email ? tr`Signed in to ${name} as ${a.email}` : tr`Signed in to ${name}`;
    if (!a.expires || a.expires.getTime() - Date.now() > EXPIRING_MS) return { level: 'ok', text: who };
    return {
      level: 'warn',
      text: tr`${who}; the login expires before ${a.expires.toLocaleDateString('sv-SE')}`,
      ...handle,
    };
  } catch (e) {
    if (e instanceof LineError)
      return { level: 'fail', text: e.message, fix: tr`Check that the VPN software is running` };
    return { level: 'fail', text: (e as Error).message, ...handle };
  }
}
