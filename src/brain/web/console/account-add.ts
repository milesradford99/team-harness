// Adds an account (D-90): signs in to a Claude or Google account, or enters a provider's API key. It is registered once
// verified and can then be chosen in a bot's settings.
import {
  type Account,
  everyBot,
  firstBot,
  freeName,
  LOGIN_NAMES,
  type LoginType,
  loginType,
  type Settings,
} from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import type { Asked } from '../../model-check.ts';
import { ownAccount } from '../../own-login.ts';
import { KEY_KEEP, keyIn, newLogin, tryKey } from '../account-form.ts';
import { accountOf, accountsOf, badAccountName, NO_ACCOUNT, register, saveAccount } from '../accounts.ts';
import { type Act, type Screen, settingsOf, type Visit, type Web } from '../context.ts';
import { html } from '../html.ts';
import { aboutLogin, beginLogin, dropLogin, signIn, waitingLogin } from '../login.ts';
import { button, field, form } from '../ui.ts';
import { chooser, VENDORS, vendorSteps } from '../vendors.ts';
import { backWith } from './bots-pick.ts';
import { card, pad } from './parts.ts';

export const KIND: Record<Account['type'], string> = { ...LOGIN_NAMES, key: tr`API key` };
export const FOR: Record<Account['type'], string> = {
  claude: tr`For Claude Code in direct mode`,
  antigravity: tr`For Antigravity in direct mode`,
  key: tr`For bots in the sandbox`,
};
export const ADD = 'accounts/add';
export const at = (id: string) => `accounts/${id}`;

/** Where to go afterwards: from the list of bots, back there to go on switching; otherwise to the account. */
export const addedAt = (w: Web, id: string, bots: string) => backWith(w, bots, id) ?? at(id);

export const nameField = (value: string | undefined, hint?: string) =>
  field('title', tr`Account name`, { value, ...(hint ? { hint, placeholder: tr`Optional` } : { required: true }) });

export function addAccountPage(w: Web, { q, keep }: Visit): Screen {
  const asked = keep.type || q.get('type') || '';
  const type = Object.hasOwn(KIND, asked) ? (asked as Account['type']) : 'claude';
  // From the list of bots: remembers which ones were selected, to go on switching afterwards.
  const bots = keep.for || q.get('for') || '';
  const from = bots && `&for=${encodeURIComponent(bots)}`;
  const waiting = w.adding && loginType(w.adding.id) === type && waitingLogin(w, w.adding.id);
  const tabs = html`<nav class="pick" aria-label="${tr`Type of account`}">${(Object.keys(KIND) as Account['type'][]).map((t) => html`<a href="${ADD}?type=${t}${from}"${t === type && html` aria-current="true"`}>${KIND[t]}<small>${FOR[t]}</small></a>`)}</nav>`;
  const title = nameField(
    keep.title,
    tr`Used to tell accounts apart in a bot's settings. Leave it empty to have it named automatically.`,
  );
  const which = html`<input type="hidden" name="type" value="${type}"><input type="hidden" name="for" value="${bots}">`;
  const login = (kind: LoginType) =>
    form(
      'account-login-add',
      tr`Getting the sign-in link`,
      which,
      title,
      html`<p class="soft small">${aboutLogin(kind)}</p><div class="end">${button(tr`Get the sign-in link`)}</div>`,
    );
  const key = () => {
    const asked = keep.with || q.get('with') || '';
    const id = Object.hasOwn(VENDORS, asked) ? asked : 'anthropic';
    return html`${chooser(id, (v) => `${ADD}?type=key&with=${v}${from}`)}${form(
      'account-key-add',
      tr`Verifying, up to 1 minute`,
      which,
      title,
      vendorSteps(id, { keep, typed: w.key?.vendor === `accounts:${id}` }),
      html`<div class="end">${button(tr`Verify and add`)}</div>`,
    )}`;
  };
  return {
    title: tr`Add an account`,
    at: 'accounts',
    up: ['accounts', tr`Model accounts`],
    body: waiting
      ? signIn(waiting, 'account-code', 'account-cancel')
      : card(tr`Type of account`, pad(tabs, type === 'key' ? key() : login(type))),
  };
}

/**
 * Which configuration to verify the key with: that of the bots using it; without any, it goes through the line if one
 * is configured.
 */
export function keyTrial(w: Web, id: string, a: Account, name: string): Asked {
  const s = settingsOf(w) as Settings;
  const same = everyBot(s).filter((b) => b.settings.model?.account === id);
  const { direct: _, line: _line, ...own } = firstBot(s).settings;
  const line = same.length ? same.find((b) => b.settings.line)?.settings.line : s.line;
  if (a.type !== 'key') throw new Error(NO_ACCOUNT.bad);
  const model = { account: id, name, url: a.url, auth: a.auth };
  return { settings: { ...own, agent: 'claude-code', ...(line ? { line } : {}), model } };
}

const addKey: Act = async (w, f) => {
  const keep = { type: 'key', ...f.keep('title', 'for', ...KEY_KEEP) };
  const again = (bad: string) => ({ go: `${ADD}?type=key`, bad: tr`The account was not added. ${bad}`, keep });
  const title = f.get('title');
  const wrong = title && badAccountName(w, title);
  if (wrong) return again(wrong);
  const picked = keyIn(w, f, 'accounts');
  if ('bad' in picked) return again(picked.bad);
  const { account: id, name } = picked.model;
  const go = addedAt(w, id, f.get('for'));
  const a = picked.add[id] as Account;
  try {
    const r = await tryKey(w, keyTrial(w, id, a, name), picked);
    if ('bad' in r) return again(r.bad);
    if (accountOf(w, id))
      return { go, good: tr`This API key is already in the account "${a.name}" and was not added again.` };
    saveAccount(w, id, { ...a, ...(title ? { name: title } : {}) });
    return { go, good: tr`The API key is verified and the account was added.` };
  } catch (e) {
    return again((e as Error).message);
  }
};

const addLogin: Act = async (w, f) => {
  const title = f.get('title');
  const type: LoginType = f.get('type') === 'antigravity' ? 'antigravity' : 'claude';
  const go = `${ADD}?type=${type}`;
  const keep = f.keep('title', 'for');
  const bad = title && badAccountName(w, title);
  if (bad) return { go, bad, keep };
  dropLogin(w);
  const all = accountsOf(w);
  const { account: id, add } = newLogin(type, all, title || undefined);
  if (await ownAccount(w.state, id)) {
    register(w, add);
    return {
      go: addedAt(w, id, f.get('for')),
      good: tr`The account was added with the earlier login kept on this machine. Sign in again if you want to change it.`,
    };
  }
  try {
    await beginLogin(w, id);
  } catch (e) {
    return { go, bad: (e as Error).message, keep };
  }
  w.adding = { id, name: add[id]?.name ?? freeName(KIND[type], all), bots: f.get('for') };
  return { go };
};

export const addAccountActs: Record<string, Act> = { 'account-login-add': addLogin, 'account-key-add': addKey };
