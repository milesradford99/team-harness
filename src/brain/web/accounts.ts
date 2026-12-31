// Which accounts are registered and who uses them, renaming and deleting (D-90). Accounts are kept separately and a bot
// only names the one it uses; the form for choosing one is in account-form.ts.

import { rmSync } from 'node:fs';
import {
  type Account,
  type Accounts,
  everyBot,
  freeName,
  isLogin,
  type KeyAccount,
  MAX_NAME,
  type RunSettings,
  type Settings,
  upgraded,
  usesAccount,
} from '../../config/index.ts';
import { accountHome } from '../../executor/index.ts';
import { plural, tr } from '../../lang/index.ts';
import { readApplied } from '../applied.ts';
import { ownLogout } from '../own-login.ts';
import { botTitle } from './bots.ts';
import { change, mark, marks, settingsOf, unapplied, type Web } from './context.ts';

export type Mode = 'sandbox' | 'direct';
const MODES: Mode[] = ['sandbox', 'direct'];

/**
 * What the side that was switched away from left behind. The line is shared by the bots, so switching leaves it alone;
 * earlier, switching to a side that cannot use a line moved it here, and it is put back when switching back.
 */
export type Kept = Pick<Settings, 'agent' | 'model' | 'direct' | 'line'> & { ok: boolean };

export const keptKey = (m: Mode) => `mode:${m}`;
const parked = (w: Web, m: Mode): (Kept & { accounts?: Accounts }) | undefined => {
  const old = JSON.parse(marks(w).get(keptKey(m)) ?? 'null');
  return old ? (upgraded(old) as unknown as Kept & { accounts?: Accounts }) : undefined;
};
export function kept(w: Web, m: Mode): Kept | undefined {
  const old = parked(w, m);
  if (!old) return undefined;
  const { accounts: _, ...own } = old;
  return own;
}

/**
 * All accounts. For a side switched away from before the upgrade, the account is not in the configuration yet but
 * counts too.
 */
export function accountsOf(w: Web): Accounts {
  const all = { ...settingsOf(w)?.accounts };
  for (const m of MODES)
    for (const [id, a] of Object.entries(parked(w, m)?.accounts ?? {}))
      if (!Object.hasOwn(all, id)) all[id] = { ...a, name: freeName(a.name, all) };
  return all;
}

export const accountOf = (w: Web, id: string | undefined): Account | undefined => {
  const all = accountsOf(w);
  return id !== undefined && Object.hasOwn(all, id) ? all[id] : undefined;
};
export const keyAccounts = (all: Accounts): [string, KeyAccount][] =>
  Object.entries(all).flatMap(([id, a]) => (a.type === 'key' ? [[id, a]] : []));

export const NO_ACCOUNT = { go: 'bots', bad: tr`This account does not exist.` };

export const accountIn = ({ model, direct }: Pick<RunSettings, 'model' | 'direct'>) =>
  model?.account ?? direct?.account;

interface AccountUser {
  id: string | undefined;
  title: string;
  /** Only used when the first bot switches to the other mode. */
  later: boolean;
  /** It is a backup account of that bot (D-105). */
  spare: boolean;
}

const RENEWED = (id: string) => `renewed:${id}`;
/** Just signed in again or replaced the key: earlier failed authentications no longer count. */
export const renewed = (w: Web, id: string) => mark(w, RENEWED(id), String(Date.now()));
export const renewedAt = (w: Web, id: string | undefined): number =>
  id === undefined ? 0 : Number(marks(w).get(RENEWED(id)) ?? 0);

/** Which bots use this account. */
export function accountUsers(w: Web, id: string): AccountUser[] {
  const s = settingsOf(w);
  if (!s) return [];
  const now = everyBot(s)
    .filter((b) => usesAccount(b.settings, id))
    .map((b) => ({ id: b.id, title: botTitle(w, b.id), later: false, spare: accountIn(b.settings) !== id }));
  const other: Mode = s.direct ? 'sandbox' : 'direct';
  const old = kept(w, other);
  if (!old || !usesAccount(old, id)) return now;
  return [...now, { id: undefined, title: botTitle(w, undefined), later: true, spare: accountIn(old) !== id }];
}

/** Whether a name can be used; if not, says why. id: the one being renamed. */
export function badAccountName(w: Web, name: string, id?: string): string | undefined {
  if (!name) return tr`Enter a name for the account.`;
  if (name.length > MAX_NAME) return tr`The name of an account can have at most ${MAX_NAME} characters.`;
  const used = Object.entries(accountsOf(w)).some(([x, a]) => x !== id && a.name === name);
  return used ? tr`The account name "${name}" is already in use.` : undefined;
}

/** Registers several accounts; existing ones are replaced with the new content. */
export const register = (w: Web, add: Accounts) => change(w, { accounts: { ...accountsOf(w), ...add } }, true);
/** Adds or renames one. Running tasks are not affected; it is used once a bot is bound to it. */
export const saveAccount = (w: Web, id: string, a: Account) => register(w, { [id]: a });

const removeHome = (w: Web, id: string) =>
  rmSync(accountHome(w.state.dataDir, id), { recursive: true, force: true, maxRetries: 3 });

/**
 * If signing in failed and the account was never registered, removes the directory created for it. The first one's
 * directory may have been registered before and contain conversations, so it is left alone.
 */
export function forgetHome(w: Web, id: string) {
  if (/-/.test(id) && !accountOf(w, id)) removeHome(w, id);
}

/** Deletes an account and its credential; returns why it cannot be deleted. */
export async function dropAccount(w: Web, id: string): Promise<string | undefined> {
  const all = accountsOf(w);
  const a = all[id];
  if (!a) return NO_ACCOUNT.bad;
  const now = accountUsers(w, id).filter((u) => !u.later);
  if (now.length)
    return tr`${now.map((u) => tr`The bot "${u.title}"`).join(tr`, `)} ${plural(now.length, 'uses', 'use')} this account. Choose another one there first.`;
  const applied = readApplied(w.state);
  if ('busy' in applied && applied.busy.includes(id))
    return tr`A running task still uses this account. It can be deleted once the task has finished.`;
  if (unapplied(w))
    return tr`There are changes that are not in effect yet, so the running service may still use this account. It can be deleted once they are.`;
  if (isLogin(a)) await ownLogout(w.state, id);
  else w.state.secrets.remove(id);
  const other: Mode = settingsOf(w)?.direct ? 'sandbox' : 'direct';
  const old = kept(w, other);
  if (old && usesAccount(old, id)) mark(w, keptKey(other), undefined);
  mark(w, RENEWED(id), undefined);
  const { [id]: _, ...rest } = all;
  change(w, { accounts: Object.keys(rest).length ? rest : undefined }, true);
  if (isLogin(a)) removeHome(w, id);
  return undefined;
}
