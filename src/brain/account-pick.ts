// Which account a bot uses next (D-105): the first choice while it has quota; once it is used up, a backup account if
// an admin clicked or switching is automatic, until the first choice resets.
// The service asks before every turn, and the web pages and the admins' cards use it too, so they all say the same.
// Only the accounts an admin set up for the bot can be chosen (INV-12).
import type { DatabaseSync } from 'node:sqlite';
import { type Bot, loginType } from '../config/index.ts';
import { tr } from '../lang/index.ts';
import type { AccountDesk, AccountState } from '../session/index.ts';
import { type SpentNow, sessionAccount, spentNow, type UsedNow, useAccount, usedNow } from './account-state.ts';

/** The first choice is used up, a backup is available, and an admin has to click. */
export interface Asking extends SpentNow {
  /** Which account is used up. */
  account: string;
  /** What it can be switched to, in the order of the configuration. */
  options: string[];
}

type Direct = NonNullable<Bot['settings']['direct']> & { account: string };

/**
 * Only for direct mode with a registered Claude account; elsewhere (sandbox, the machine's own login, Google accounts)
 * the account cannot be switched, so everything is undefined.
 */
export function pickOf(db: DatabaseSync, { id, settings }: Pick<Bot, 'id' | 'settings'>): AccountPick | undefined {
  const { direct, agent = 'claude-code' } = settings;
  if (!direct?.account || agent !== 'claude-code' || loginType(direct.account) !== 'claude') return undefined;
  return new AccountPick(db, id, { ...direct, account: direct.account });
}

export class AccountPick implements AccountDesk {
  readonly #db: DatabaseSync;
  /** Which bot; the first one has no number. */
  readonly bot: string | undefined;
  readonly first: string;
  readonly spares: readonly string[];
  readonly auto: boolean;
  readonly #model: string | undefined;

  constructor(db: DatabaseSync, bot: string | undefined, direct: Direct) {
    this.#db = db;
    this.bot = bot;
    this.first = direct.account;
    this.spares = direct.spares ?? [];
    this.auto = direct.autoSwitch === true;
    this.#model = direct.model;
  }

  get holds(): boolean {
    return this.spares.length > 0;
  }

  get all(): string[] {
    return [this.first, ...this.spares];
  }

  spent = (account: string): SpentNow | undefined => spentNow(this.#db, account, this.#model);

  /** It was switched and that still holds; not if the account it was switched to is no longer in the configuration. */
  get switched(): UsedNow | undefined {
    const used = usedNow(this.#db, this.bot);
    return used && this.spares.includes(used.account) ? used : undefined;
  }

  /** Which one new threads use now; missing if none is available or nobody has clicked yet. */
  get now(): string | undefined {
    const ok = (id: string | undefined) => id !== undefined && !this.spent(id);
    const used = this.switched?.account;
    if (ok(used)) return used;
    if (ok(this.first)) return this.first;
    const next = this.auto ? this.spares.find(ok) : undefined;
    if (next) this.use(next, '');
    return next;
  }

  /**
   * Which one a turn with its own model uses (scheduled tasks, D-107): whether an account is used up depends on that
   * model.
   * It is chosen for this turn only and the bot's other tasks do not switch along; a backup account no admin clicked is
   * only used if switching is automatic.
   */
  #forModel(at: string | undefined, model: string): string | undefined {
    const able = [at, this.switched?.account, this.first, ...(this.auto ? this.spares : [])];
    return able.find((id) => id !== undefined && this.all.includes(id) && !spentNow(this.#db, id, model));
  }

  /**
   * Which one this session uses next. After the first choice resets, sessions already moved stay where they are until
   * that one is used up too, which saves a move.
   */
  target(sessionKey: string, model = this.#model): string | undefined {
    const at = sessionAccount(this.#db, sessionKey);
    if (model !== undefined && model !== this.#model) return this.#forModel(at, model);
    const stays = at !== undefined && this.all.includes(at) && !this.spent(at);
    return this.switched || !stays ? (this.now ?? (stays ? at : undefined)) : at;
  }

  /** Switches to this one; by: who did it. Switching to the first choice cancels the switch. */
  use(account: string, by: string) {
    const until = this.spent(this.first)?.resetsAt;
    useAccount(this.#db, this.bot, this.first, account === this.first ? undefined : { account, until, by });
  }

  /** Whether to ask the admins. */
  get asking(): Asking | undefined {
    if (this.auto || this.now) return undefined;
    const spent = this.spent(this.first);
    const options = this.spares.filter((id) => !this.spent(id));
    return spent && options.length ? { ...spent, account: this.first, options } : undefined;
  }

  /** When all are used up, the one that resets first. */
  soonest(model = this.#model): SpentNow {
    const spent = this.all.flatMap((id) => spentNow(this.#db, id, model) ?? []);
    const [first] = spent.sort((a, b) => a.resetsAt - b.resetsAt);
    const said = spent.length > 1 ? tr`The quota of all accounts is used up` : (first?.said ?? '');
    return { said, resetsAt: first?.resetsAt ?? Date.now() };
  }

  state(sessionKey: string, model?: string): AccountState {
    const target = this.target(sessionKey, model);
    if (target) return { ready: true, spare: target !== this.first };
    const { asking } = this;
    if (asking) return { ready: false, said: asking.said, resetsAt: asking.resetsAt, asking: true };
    return { ready: false, ...this.soonest(model), asking: false };
  }
}
