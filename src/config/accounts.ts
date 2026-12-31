// Accounts: the credentials agents use to reach models, registered separately; a bot only says which one it uses
// (D-90). Several bots can share one or each have their own.
// accounts in config.json only has names and addresses; the credentials are stored elsewhere by id: API keys in
// secrets.json, Claude logins in a directory of the same name in the data directory.
import { randomBytes } from 'node:crypto';
import { tr } from '../lang/index.ts';
import { AGENT_NAMES, type AgentKind, type RunSettings } from './run-settings.ts';
import { httpUrl, type Shape, section } from './shape.ts';

/**
 * Accounts with their own login, for direct bots: Claude Code uses Claude accounts (D-78), Antigravity uses Google
 * accounts (D-92).
 */
export type LoginType = 'claude' | 'antigravity';
export interface LoginAccount {
  type: LoginType;
  name: string;
}

/**
 * The API key of a model service, for bots in the sandbox. The key is only ever sent to this address; another address
 * means another account (INV-19).
 */
export interface KeyAccount {
  type: 'key';
  name: string;
  /**
   * The address of the model service, possibly with a path prefix, such as https://ark.cn-beijing.volces.com/api/plan.
   */
  url: string;
  /** Which header the key goes into. */
  auth: 'x-api-key' | 'bearer';
}

export type Account = LoginAccount | KeyAccount;
export type Accounts = Record<string, Account>;

/** Which login each agent uses; those not listed can only use the one on this machine. */
export const LOGIN_OF: Partial<Record<AgentKind, LoginType>> = {
  'claude-code': 'claude',
  antigravity: 'antigravity',
};
export const LOGIN_NAMES: Record<LoginType, string> = { claude: tr`Claude account`, antigravity: tr`Google account` };

export const isLogin = (a: Account | undefined): a is LoginAccount => a !== undefined && a.type !== 'key';

/** Ids are used as directory names and credential names, so only these forms are allowed. */
const FIRST: Record<Account['type'], string> = { claude: 'claude', antigravity: 'antigravity', key: 'model' };
const typeOf = (id: string) => {
  const first = /^([a-z]+)(-[0-9a-f]{16})?$/.exec(id)?.[1];
  return (Object.keys(FIRST) as Account['type'][]).find((t) => FIRST[t] === first);
};

/** The id tells which login it is, even for one not registered yet; throws if it is not a login. */
export function loginType(id: string): LoginType {
  const type = typeOf(id);
  if (!type || type === 'key') throw new Error(tr`Account ${id} does not have its own login.`);
  return type;
}

export const MAX_NAME = 30;

/** The id of a new account. */
export function newAccountId(type: Account['type'], taken: Accounts = {}): string {
  return Object.hasOwn(taken, FIRST[type]) ? `${FIRST[type]}-${randomBytes(8).toString('hex')}` : FIRST[type];
}

/** Adds a number if the name is taken. */
export function freeName(want: string, taken: Accounts): string {
  const used = new Set(Object.values(taken).map((a) => a.name));
  const base = want.slice(0, MAX_NAME - 3);
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!used.has(name)) return name;
  }
}

function accountOf(id: string, value: unknown): Account {
  const where = `accounts.${id}`;
  const { type, name: raw, url, auth = 'x-api-key' } = section(value, where, ['type', 'name', 'url', 'auth']);
  const known = (Object.keys(FIRST) as Account['type'][]).find((t) => t === type);
  if (!known) throw new Error(tr`${where}.type must be one of ${Object.keys(FIRST).join(tr`, `)}.`);
  if (typeOf(id) !== known)
    throw new Error(
      tr`The format of the account id ${id} is wrong; add accounts under "Model accounts" in the admin console.`,
    );
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > MAX_NAME)
    throw new Error(tr`${where}.name (the account name) must have 1 to ${MAX_NAME} characters.`);
  if (known !== 'key') return { type: known, name };
  if (auth !== 'x-api-key' && auth !== 'bearer') throw new Error(tr`${where}.auth must be x-api-key or bearer.`);
  return { type: known, name, url: httpUrl(url, `${where}.url`), auth };
}

export function accountsSettings(value: unknown): Accounts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(tr`accounts must be an object.`);
  const all = Object.fromEntries(Object.entries(value).map(([id, v]) => [id, accountOf(id, v)]));
  const names = Object.values(all).map((a) => a.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(tr`The account name "${twice}" is used twice.`);
  return all;
}

/** Which accounts a bot has: the preferred one first, then the backups (D-105). */
export const accountsUsed = ({ model, direct }: Pick<RunSettings, 'model' | 'direct'>): string[] =>
  [model?.account ?? direct?.account, ...(direct?.spares ?? [])].filter((id) => id !== undefined);
export const usesAccount = (run: Pick<RunSettings, 'model' | 'direct'>, id: string) => accountsUsed(run).includes(id);

/** The account named by a bot must exist and be of a kind it can use. */
export function checkAccount(accounts: Accounts, run: RunSettings) {
  // Backup accounts are of the same kind as the preferred one (D-105), so content only goes to the same provider
  // (INV-19).
  for (const id of accountsUsed(run)) checkOne(accounts, run, id);
}

function checkOne(accounts: Accounts, { agent = 'claude-code', model, direct }: RunSettings, id: string) {
  const found = Object.hasOwn(accounts, id) ? accounts[id] : undefined;
  if (!found) throw new Error(tr`Account ${id} does not exist; add it under "Model accounts" in the admin console.`);
  if (model && found.type !== 'key')
    throw new Error(
      tr`Sandbox mode needs an API key and cannot use the ${LOGIN_NAMES[found.type as LoginType]} "${found.name}".`,
    );
  if (!direct) return;
  if (found.type === 'key') throw new Error(tr`Direct mode cannot use the API key "${found.name}".`);
  if (found.type !== LOGIN_OF[agent])
    throw new Error(tr`${AGENT_NAMES[agent]} cannot use the ${LOGIN_NAMES[found.type]} "${found.name}".`);
}

const shape = (v: unknown): Shape | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Shape) : undefined;

/**
 * Each bot used to have its own address or login (D-78, D-88). When read, these become accounts while the credentials
 * stay where they are: the id is the former credential or directory name.
 * Only the next save writes the new form and keeps a copy of the old one (settings.ts), so rolling back still works.
 */
export function upgraded(value: Shape): Shape {
  const accounts: Record<string, unknown> = { ...shape(value.accounts) };
  const add = (id: string, a: Account) => {
    if (!Object.hasOwn(accounts, id)) accounts[id] = { ...a, name: freeName(a.name, accounts as Accounts) };
    return id;
  };
  const run = (v: Shape, key: string): Shape => {
    const [model, direct] = [shape(v.model), shape(v.direct)];
    if (model && 'url' in model) {
      const { url, auth = 'x-api-key', ...rest } = model;
      const name = typeof url === 'string' && URL.canParse(url) ? new URL(url).host : tr`API key`;
      return { ...v, model: { account: add(key, { type: 'key', name, url, auth } as KeyAccount), ...rest } };
    }
    if (direct?.login === 'own') {
      const { login: _, ...rest } = direct;
      return { ...v, direct: { account: add(FIRST.claude, { type: 'claude', name: tr`Claude account` }), ...rest } };
    }
    return v;
  };
  const first = run(value, FIRST.key);
  const bots = Array.isArray(value.bots)
    ? value.bots.map((b) => {
        const app = shape(shape(b)?.feishu)?.appId;
        const hex = typeof app === 'string' ? app.toLowerCase().replace(/^cli_/, '') : '';
        return shape(b) ? run(b, `${FIRST.key}-${hex}`) : b;
      })
    : undefined;
  const some = Object.keys(accounts).length > 0 || value.accounts !== undefined;
  return { ...first, ...(bots ? { bots } : {}), ...(some ? { accounts } : {}) };
}

/** Still the old form, replaced when saving. */
export const oldStyle = (value: Shape): boolean =>
  value.accounts === undefined && upgraded(value).accounts !== undefined;
