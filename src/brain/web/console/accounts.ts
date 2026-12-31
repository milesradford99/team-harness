// Accounts: the credentials agents use to reach models, managed separately (D-90). Here they are renamed, given another
// key, signed in and deleted; they are added in account-add.ts, and which bot uses which is chosen in the bot's
// settings.
import { type Account, everyBot, firstBot, isLogin, loginType, type Settings } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { tryModel } from '../../models.ts';
import { ownAccount, ownLogout } from '../../own-login.ts';
import { forgetPlan } from '../../plan.ts';
import { keyIn, tryKey } from '../account-form.ts';
import {
  accountOf,
  accountsOf,
  accountUsers,
  badAccountName,
  dropAccount,
  NO_ACCOUNT,
  renewed,
  saveAccount,
} from '../accounts.ts';
import { type Act, mark, type Part, type Screen, settingsOf, type View, type Visit, type Web } from '../context.ts';
import { FIRST } from '../data.ts';
import { type Html, html, table } from '../html.ts';
import { accountRows, beginLogin, dropLogin, handIn, signIn, waitingLogin } from '../login.ts';
import { planCell, planRow } from '../plan-view.ts';
import { button, careful, field, form, later, press, row, rows } from '../ui.ts';
import { ADD, addAccountPage, addedAt, at, FOR, KIND, keyTrial, nameField } from './account-add.ts';
import { block, card, chip, empty, facts, pad } from './parts.ts';

const users = (w: Web, id: string): Html | string => {
  const how = (u: { later: boolean; spare: boolean }) =>
    [u.spare && tr`backup`, u.later && tr`after switching modes`].filter(Boolean);
  const list = accountUsers(w, id).map((u) => (how(u).length ? tr`${u.title} (${how(u).join(tr`; `)})` : u.title));
  return list.length ? list.join(tr`, `) : html`<span class="soft">${tr`Not used`}</span>`;
};

/** Whether it works. The login has to be asked from the official program, so it comes later. */
function stateChip(w: Web, id: string, a: Account): Html {
  if (isLogin(a)) return later(`account-state?account=${id}`, tr`Reading`);
  return w.state.secrets.get(id) === undefined ? chip('bad', tr`No API key`) : chip('ok', tr`Saved`);
}

export const accountState: Part = async (w, { q }) => {
  const id = q.get('account') ?? '';
  if (!isLogin(accountOf(w, id))) return html``;
  try {
    const now = await ownAccount(w.state, id);
    return now
      ? html`${chip('ok', tr`Signed in`)}<div class="soft small">${now.email}</div>`
      : chip('bad', tr`Not signed in`);
  } catch (e) {
    return html`${chip('warn', tr`Could not read it`)}<div class="soft small">${(e as Error).message}</div>`;
  }
};

export const accountsPage: View = (w): Screen => {
  const lines = Object.entries(accountsOf(w)).map(([id, a]) => [
    html`<a href="${at(id)}"><b>${a.name}</b></a>`,
    html`${KIND[a.type]}<div class="soft small">${a.type === 'key' ? new URL(a.url).host : FOR[a.type]}</div>`,
    users(w, id),
    stateChip(w, id, a),
    isLogin(a) ? planCell(w, id) : html`<span class="soft">–</span>`,
    html`<a class="btn quiet mini" href="${at(id)}">${tr`Settings`}</a>`,
  ]);
  const none = empty(
    tr`No accounts yet`,
    tr`Bots in direct mode can also use this machine's login and need no account.`,
  );
  return {
    title: tr`Model accounts`,
    lead: tr`The Claude accounts, Google accounts and API keys bots use to reach models. Several bots can share an account; choose it in the bot's settings.`,
    at: 'accounts',
    actions: html`<a class="btn" href="${ADD}">${tr`Add an account`}</a>`,
    body: block(table([tr`Account`, tr`Type`, tr`Used by bots`, tr`Status`, tr`Plan usage`, ''], lines, none)),
  };
};

/**
 * Replacing a key really asks once: with the model of a bot that uses it, or one that has to be entered if there is
 * none.
 */
function keyCard(w: Web, id: string, { keep }: Visit): Html {
  const used = everyBot(settingsOf(w) as Settings).find((b) => b.settings.model?.account === id);
  const many = accountUsers(w, id).length > 0;
  return card(
    tr`API key`,
    pad(
      form(
        'account-key',
        tr`Verifying, up to 1 minute`,
        html`<input type="hidden" name="account" value="${id}">`,
        field('key', tr`New API key`, {
          secret: true,
          required: true,
          ...(many ? { hint: tr`Once saved, the bots using this account switch to the new API key right away.` } : {}),
        }),
        used
          ? html`<input type="hidden" name="name" value="${used.settings.model?.name}">`
          : field('name', tr`Model name`, {
              value: keep.name,
              required: true,
              hint: tr`Only used for the verification.`,
            }),
        html`<div class="end">${button(tr`Verify and replace`)}</div>`,
      ),
    ),
  );
}

/** One in use cannot be deleted; says who uses it first. */
function dropPart(w: Web, id: string, a: Account): Html {
  const list = accountUsers(w, id);
  if (list.some((u) => !u.later))
    return pad(
      html`<p class="soft small">${tr`An account in use cannot be deleted. Choose another one in the bot's settings first.`}</p>`,
    );
  const lost = isLogin(a)
    ? tr`This signs out and deletes the conversations kept for this account. `
    : tr`The API key is deleted from this machine. `;
  const parked = list.length
    ? tr`If "${list[0]?.title}" switches to the other mode, its account has to be chosen again. `
    : '';
  return careful(
    tr`Delete the account`,
    tr`${lost}${parked}This cannot be undone.`,
    press('account-drop', tr`Delete`, { kind: 'no mini', with: { account: id } }),
  );
}

export const accountPage: View = (w, v): Screen | undefined => {
  if (v.rest === 'add') return addAccountPage(w, v);
  const id = v.rest ?? '';
  const a = accountOf(w, id);
  if (!a) return undefined;
  const login = isLogin(a) && waitingLogin(w, id);
  const rename = form(
    'account-name',
    tr`Saving`,
    html`<input type="hidden" name="account" value="${id}">`,
    html`<div class="line">${nameField(v.keep.title ?? a.name)}${button(tr`Save`, 'quiet')}</div>`,
  );
  const about: [string, string][] = [
    [tr`Type`, tr`${KIND[a.type]}, ${FOR[a.type]}`],
    ...(a.type === 'key' ? [[tr`API address`, a.url] satisfies [string, string]] : []),
  ];
  const list = accountUsers(w, id).map((u) =>
    row({
      title: u.title,
      note: [u.spare && tr`Backup account`, u.later && tr`Used after switching to the other mode`]
        .filter(Boolean)
        .join(tr`; `),
      action: html`<a class="btn quiet mini" href="bots/${u.id ?? FIRST}">${tr`Settings`}</a>`,
    }),
  );
  return {
    title: a.name,
    at: 'accounts',
    up: ['accounts', tr`Model accounts`],
    body: html`${login && signIn(login, 'account-code', 'account-cancel')}
${card(tr`Basics`, pad(facts(about), rename), dropPart(w, id, a))}
${a.type === 'key' ? keyCard(w, id, v) : !login && card(tr`Login`, later(`account-login?account=${id}`, tr`Reading the login`))}
${isLogin(a) && !login && card(tr`Plan usage`, rows([planRow(w, id, tr`Subscription quota`)]))}
${card(tr`Used by bots`, list.length ? rows(list) : empty(tr`No bot uses this account`, tr`Choose it in a bot's settings.`, html`<a class="btn quiet" href="bots">${tr`Go to the bots`}</a>`))}`,
  };
};

/**
 * The login state, also shown on a bot's settings page, so there is no need to go through the first bot's page (D-89).
 */
export const accountLogin: Part = (w, { q }) => {
  const id = q.get('account') ?? '';
  if (!isLogin(accountOf(w, id))) return { go: 'accounts' };
  const go = { account: id };
  return accountRows(w, id, { login: ['account-login', go], logout: ['account-logout', go], margin: pad });
};

/**
 * The first bot uses it: after signing in again it has to be verified once more before the checks stop saying it
 * failed. Returns why it failed.
 */
async function recheckFirst(w: Web, id: string): Promise<string | undefined> {
  const s = settingsOf(w);
  if (s?.direct?.account !== id) return undefined;
  const r = await tryModel(w.state, firstBot(s));
  mark(w, 'model-ok', 'bad' in r ? undefined : String(Date.now()));
  return 'bad' in r ? r.bad.text : undefined;
}

const changeKey: Act = async (w, f) => {
  const id = f.get('account');
  const a = accountOf(w, id);
  if (a?.type !== 'key') return NO_ACCOUNT;
  const picked = keyIn(w, f, 'accounts');
  if ('bad' in picked) return { bad: picked.bad };
  const r = await tryKey(w, keyTrial(w, id, a, picked.model.name), picked);
  if ('bad' in r) return { bad: tr`The API key was not replaced. ${r.bad}`, keep: f.keep('name') };
  renewed(w, id);
  return { good: tr`The API key was replaced, effective immediately.` };
};

export const accountActs: Record<string, Act> = {
  'account-key': changeKey,
  'account-name': (w, f) => {
    const id = f.get('account');
    const a = accountOf(w, id);
    if (!a) return NO_ACCOUNT;
    const name = f.get('title');
    const bad = badAccountName(w, name, id);
    if (bad) return { bad, keep: { title: name } };
    saveAccount(w, id, { ...a, name });
    return { good: tr`The name was saved.` };
  },
  'account-login': async (w, f) => {
    const id = f.get('account');
    if (!isLogin(accountOf(w, id))) return NO_ACCOUNT;
    await beginLogin(w, id);
    return { go: at(id) };
  },
  'account-code': async (w, f) => {
    const { adding } = w;
    const account = w.login?.account ?? adding?.id;
    if (!account) return { go: 'accounts', bad: tr`The sign-in has expired. Sign in again.` };
    const type = loginType(account);
    const mine = adding?.id === account ? adding : undefined;
    const add = mine && { [account]: { type, name: mine.name } };
    const bad = await handIn(w, f.get('code'), { account, add });
    if (bad !== undefined) return { go: accountOf(w, account) ? at(account) : `${ADD}?type=${type}`, bad };
    w.adding = undefined;
    renewed(w, account);
    const problem = await recheckFirst(w, account);
    if (problem) return { go: at(account), bad: tr`Signed in, but the bot did not pass the verification: ${problem}` };
    return mine
      ? { go: addedAt(w, account, mine.bots), good: tr`The account was added.` }
      : { go: at(account), good: tr`Signed in to the ${KIND[type]}.` };
  },
  'account-cancel': (w) => {
    const id = w.login?.account;
    dropLogin(w);
    w.adding = undefined;
    return { go: id && accountOf(w, id) ? at(id) : 'accounts' };
  },
  'account-logout': async (w, f) => {
    const id = f.get('account');
    if (!isLogin(accountOf(w, id))) return NO_ACCOUNT;
    dropLogin(w);
    await ownLogout(w.state, id);
    forgetPlan(w.state.db, id);
    if (settingsOf(w)?.direct?.account === id) mark(w, 'model-ok', undefined);
    return { good: tr`Signed out. Bots using this account cannot do tasks until someone signs in again.` };
  },
  'account-drop': async (w, f) => {
    const id = f.get('account');
    const name = accountOf(w, id)?.name;
    if (w.login?.account === id) dropLogin(w);
    const bad = await dropAccount(w, id);
    return bad ? { bad } : { go: 'accounts', good: tr`The account "${name}" was deleted.` };
  },
};
