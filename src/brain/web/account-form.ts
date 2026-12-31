// The form for choosing a bot's account (D-90): one that is registered, or a new one added on the spot. Shared by the
// first bot (model-step.ts, direct-step.ts) and the others.
import {
  type Accounts,
  AGENT_NAMES,
  type AgentKind,
  DIRECT_ONLY,
  type DirectRun,
  freeName,
  isLogin,
  type KeyAccount,
  LOGIN_NAMES,
  LOGIN_OF,
  type LoginType,
  type ModelSettings,
  newAccountId,
  whyDirect,
} from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import type { Asked } from '../model-check.ts';
import { tryModel } from '../models.ts';
import { accountsOf, accountUsers, keyAccounts } from './accounts.ts';
import type { Form, Visit, Web } from './context.ts';
import { effortIn } from './effort.ts';
import { type Html, html, trHtml } from './html.ts';
import { aboutLogin } from './login.ts';
import { field, more, select } from './ui.ts';
import { chooser, explain, serviceIn, sight, VENDORS, vendorNamed, vendorOf, vendorSteps } from './vendors.ts';
import { windowIn } from './window.ts';

/** A key that was entered but not verified yet is kept, separately for each bot and account. */
const slotOf = (who: string, account: string, vendor: string) => `${who}:${account || vendor}`;

interface KeyAsk {
  /** Which bot. */
  who: string;
  /** The one in use. */
  current: ModelSettings | undefined;
  /** The model in use is changed elsewhere and not asked for here. */
  fixed?: boolean;
  /** Where to go after choosing an account or a provider; parameters follow. */
  at: string;
}

interface KeyFields {
  pick: Html;
  fields: Html;
  /** The chosen one is the account in use. */
  same: boolean;
}

/** Which API key a bot in the sandbox uses: the row above has the accounts, below is what has to be filled in. */
export function keyFields(w: Web, { who, current, at, fixed }: KeyAsk, { q, keep }: Visit): KeyFields {
  const keys = keyAccounts(accountsOf(w));
  const known = (id: string | null | undefined) => keys.find(([x]) => x === id);
  const asked = keep.with || q.get('with') || '';
  const adding = Object.hasOwn(VENDORS, asked) && !keep.account;
  const found = adding ? undefined : (known(keep.account || q.get('account')) ?? known(current?.account) ?? keys[0]);
  const vendor = found ? '' : adding ? asked : 'anthropic';
  const typed = w.key?.vendor === slotOf(who, found?.[0] ?? '', vendor);
  const tile = (href: string, name: string, tag: string, on: boolean) =>
    html`<a href="${at}${href}"${on && html` aria-current="true"`}>${name}<small>${tag}</small></a>`;
  const saved =
    keys.length > 0 &&
    html`<nav class="pick" aria-label="${tr`Account`}">${keys.map(([id, a]) => tile(`account=${id}`, a.name, new URL(a.url).host, id === found?.[0]))}${tile('with=anthropic', tr`Add an API key`, tr`Use another account or provider`, !found)}</nav>`;
  const pick = html`${saved}${!found && chooser(vendor, (v) => `${at}with=${v}`)}`;
  if (!found) return { pick, fields: vendorSteps(vendor, { keep, typed }), same: false };
  const same = found[0] === current?.account;
  // Switching between accounts with the same address does not need another choice of model.
  const name = known(current?.account)?.[1].url === found[1].url ? current?.name : undefined;
  return { pick, fields: savedKey(w, found, { keep, typed, name, fixed: same && fixed ? current : undefined }), same };
}

/** With an existing account only the model is chosen. The key can be replaced too, which affects all bots using it. */
function savedKey(
  w: Web,
  [id, a]: [string, KeyAccount],
  o: { keep: Record<string, string>; typed: boolean; name: string | undefined; fixed: ModelSettings | undefined },
): Html {
  const { models } = VENDORS[vendorOf(a)] ?? { models: [] };
  const had = w.state.secrets.get(id) !== undefined;
  const many = accountUsers(w, id).length > 1;
  const key = field('key', tr`API key`, {
    secret: true,
    placeholder: o.typed
      ? tr`Entered; leave empty to keep it`
      : had
        ? tr`Saved; leave empty to keep it`
        : tr`Paste the API key`,
    required: !had && !o.typed,
    ...(many ? { hint: tr`After the change, all bots using this account use the new API key right away.` } : {}),
  });
  const value = o.keep.name || o.name || models[0];
  const name = o.fixed
    ? html`<input type="hidden" name="name" value="${value}"><input type="hidden" name="effort" value="${o.fixed.effort ?? ''}"><input type="hidden" name="context" value="${o.fixed.context ?? ''}">`
    : field('name', tr`Model name`, { value, choices: models, required: true });
  return html`<input type="hidden" name="account" value="${id}">${name}${had && !o.typed && !o.fixed ? more(tr`Replace the API key`, key) : key}`;
}

export interface PickedKey {
  model: ModelSettings;
  /** The chosen account. A new one is saved together with the bot once it is verified. */
  add: Accounts;
  key: string | undefined;
}

/** The account and model chosen in the form, not verified yet. If they cannot be used, says why. */
export function keyIn(w: Web, f: Form, who: string): PickedKey | { bad: string } {
  const all = accountsOf(w);
  const [asked, vendor] = [f.get('account'), f.get('with')];
  const own = { name: f.get('name'), ...effortIn(f), ...windowIn(f) };
  const slot = slotOf(who, asked, vendor);
  if (f.get('key')) w.key = { vendor: slot, value: f.get('key') };
  const key = w.key?.vendor === slot ? w.key.value : undefined;
  if (asked) {
    const found = keyAccounts(all).find(([id]) => id === asked);
    if (!found) return { bad: tr`This account does not exist. Choose again.` };
    if (!key && w.state.secrets.get(asked) === undefined) return { bad: tr`Enter the API key of this account.` };
    return { model: { account: asked, ...own }, add: { [asked]: found[1] }, key };
  }
  // A new account needs a key of its own; another provider's key must not be sent there (INV-19).
  if (!key) return { bad: tr`Enter the API key of this provider.` };
  const service = serviceIn(f);
  const same = keyAccounts(all).find(
    ([id, a]) => a.url === service.url && a.auth === service.auth && w.state.secrets.get(id) === key,
  );
  // The key entered is one that already exists: uses that account instead of adding a second one.
  if (same) return { model: { account: same[0], ...own }, add: { [same[0]]: same[1] }, key };
  const id = newAccountId('key', all);
  const add = { [id]: { type: 'key', name: freeName(vendorNamed(vendor, service.url), all), ...service } } as const;
  return { model: { account: id, ...own }, add, key };
}
/** Really asks once. If it passes, saves the key and returns the model to put into the configuration. */
export async function tryKey(
  w: Web,
  bot: Asked,
  { model, key }: Pick<PickedKey, 'model' | 'key'>,
): Promise<{ bad: string } | { model: ModelSettings; good: string }> {
  const r = await tryModel(w.state, bot, key);
  if ('bad' in r) return { bad: explain(r.bad.text) };
  if (key) w.state.secrets.set({ name: model.account }, key);
  w.key = undefined;
  const { images } = r;
  const tried: ModelSettings = { ...model, ...(images === undefined ? {} : { images }) };
  return { model: tried, good: tr`The model ${model.name} is verified. ${sight(images)}` };
}

/** What goes back into the form if it failed, without the key. */
export const KEY_KEEP = ['account', 'with', 'url', 'name', 'auth', 'effort', 'context'];

/** Which login a bot in direct mode uses. */
export const MACHINE = 'machine';
export const NEW = 'new';

const loginsOf = (all: Accounts, type: LoginType | undefined) =>
  Object.entries(all).flatMap(([id, a]): [string, string][] => (a.type === type ? [[id, a.name]] : []));

const AGENT_TAGS: Record<AgentKind, string> = {
  'claude-code': tr`Use a Claude account`,
  antigravity: tr`Use a Google account`,
  pi: tr`Use this machine's login`,
};
/**
 * Which agent a bot in direct mode uses. Each has different logins, so it is chosen first and the logins are listed
 * below. at: parameters follow.
 */
export const agentTiles = (at: string, now: AgentKind): Html =>
  html`<nav class="pick" aria-label="${tr`Agent`}">${(Object.keys(AGENT_TAGS) as AgentKind[]).map((a) => html`<a href="${at}agent=${a}"${a === now && html` aria-current="true"`}>${AGENT_NAMES[a]}<small>${AGENT_TAGS[a]}</small></a>`)}</nav>`;
/** The agent selected on the page. */
export const agentNow = ({ q, keep }: Pick<Visit, 'q' | 'keep'>, saved: AgentKind | undefined): AgentKind => {
  const asked = keep.agent || q.get('agent') || '';
  return Object.hasOwn(AGENT_NAMES, asked) ? (asked as AgentKind) : (saved ?? 'claude-code');
};

export const BOXED_AGENTS = (Object.keys(AGENT_NAMES) as AgentKind[]).filter((a) => !DIRECT_ONLY.includes(a));
const BOXED = BOXED_AGENTS.map((a): [string, string] => [a, AGENT_NAMES[a]]);
/**
 * Which agent a bot in the sandbox uses. Those that only work in direct mode are left out with the reason; if one of
 * them is in use it cannot be carried over, and another has to be chosen by a person (D-92).
 */
export function boxedSelect(now: AgentKind | undefined, kept: string | undefined): Html {
  const must = whyDirect(now);
  const options: [string, string][] = must ? [['', tr`Choose one`], ...BOXED] : BOXED;
  const pick = select('agent', tr`Agent`, options, kept || (must ? '' : now));
  return html`${pick}${!must && html`<p class="soft small">${DIRECT_ONLY.map(whyDirect).join('')}</p>`}`;
}
/** The agent chosen for the sandbox in the form. If none is chosen, or one that only works in direct mode, says why. */
export function boxedIn(f: Form): AgentKind {
  const agent = f.get('agent') as AgentKind;
  const why = whyDirect(agent);
  if (why) throw new Error(why);
  if (!Object.hasOwn(AGENT_NAMES, agent)) throw new Error(tr`Choose the agent to use in sandbox mode.`);
  return agent;
}

/** The logins the selected agent can use, and what to know about them. value: which one is selected at first. */
export function loginSelect(all: Accounts, agent: AgentKind, value: string): Html {
  const type = LOGIN_OF[agent];
  const which = html`<input type="hidden" name="agent" value="${agent}">`;
  if (!type)
    return html`${which}<p class="soft small">${trHtml`${AGENT_NAMES[agent]} always uses the login and settings of this machine.`}</p>`;
  const own = loginsOf(all, type);
  const name = LOGIN_NAMES[type];
  const pick = select(
    'account',
    name,
    [
      ...own,
      [NEW, own.length ? tr`Sign in to another ${name}` : tr`Sign in to a separate ${name}`],
      [MACHINE, tr`Use the login and settings of ${AGENT_NAMES[agent]} on this machine`],
    ],
    value,
  );
  const direct = whyDirect(agent);
  return html`${pick}${which}<p class="soft small">${aboutLogin(type)}</p>${direct && html`<p class="soft small">${direct}</p>`}`;
}
/** Which one is selected at first. own: the present settings; without them, the first registered one. */
export function loginNow(all: Accounts, agent: AgentKind, own: DirectRun | undefined): string {
  if (own && !own.account) return MACHINE;
  const logins = loginsOf(all, LOGIN_OF[agent]).map(([id]) => id);
  return logins.find((id) => id === own?.account) ?? logins[0] ?? NEW;
}

/**
 * The login chosen in the form. A new one gets an account that is not registered yet; it is registered once signed in
 * (login.ts).
 */
export function loginIn(w: Web, agent: AgentKind, asked: string): { account?: string; add: Accounts } {
  const type = LOGIN_OF[agent];
  if (!type || !asked || asked === MACHINE) return { add: {} };
  const all = accountsOf(w);
  if (asked === NEW) return newLogin(type, all);
  const found = Object.hasOwn(all, asked) ? all[asked] : undefined;
  if (!isLogin(found) || found.type !== type) throw new Error(tr`This account does not exist. Choose again.`);
  return { account: asked, add: { [asked]: found } };
}

export function newLogin(type: LoginType, all: Accounts, name = freeName(LOGIN_NAMES[type], all)) {
  const account = newAccountId(type, all);
  const add: Accounts = { [account]: { type, name } };
  return { account, add };
}
