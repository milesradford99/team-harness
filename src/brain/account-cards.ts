// When an account's quota is used up and there are backup accounts to switch to, the admins get a private card and one
// click switches (D-105). One card per bot each time it runs out:
// if more tasks are waiting or the backup accounts change, the same card is updated; once there is an outcome, whoever
// handled it and wherever, everyone's copy shows it.
// What can be switched to is decided by account-pick.ts; other accounts coming from a card are not accepted (INV-12),
// and the card does not show the content of tasks (INV-04).
import type { DatabaseSync } from 'node:sqlite';
import { type Bot, readSettings } from '../config/index.ts';
import type { Card, Identity, PressResult } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory } from '../policy/index.ts';
import { percent, SPAN_NAMES, shortClock } from '../session/index.ts';
import { no, pressedBy } from './access-config.ts';
import { type AccountPick, type Asking, pickOf } from './account-pick.ts';
import { readPlan } from './plan.ts';

const PREFIX = 'account:';
const USE = 'use:';
/**
 * When the number of tasks changes, updates come at most this often, so the same message is not changed all the time.
 */
const REFRESH_MS = 15_000;
/** If nobody got it (no admins, or it cannot be sent), tries again after this long. */
const RESEND_MS = 60_000;

/** The parts of the session layer for sending cards and counting tasks. */
interface Cards {
  tell(card: Card, people: string[]): Promise<boolean>;
  refresh(card: Card): Promise<void>;
  settle(card: Card): Promise<void>;
  waitingAccount(bot: string | undefined): number;
  accountReady(): void;
}

interface Options {
  db: DatabaseSync;
  dataDir: string;
  /** Which bots there are now; can change while running. */
  bots: () => Bot[];
  cards: Cards;
  admins: () => string[];
  /** Only tests change this. */
  refreshMs?: number | undefined;
}

export class AccountCards {
  readonly #o: Options;
  readonly #names: AccessHistory;
  #sentAt = 0;
  #shownAt = 0;
  /**
   * The round being looked at now; a click on the card looks again at once, and two cards must not be sent at the same
   * time.
   */
  #tending: Promise<void> = Promise.resolve();

  constructor(o: Options) {
    this.#o = o;
    this.#names = new AccessHistory(o.db);
    o.db.exec('CREATE TABLE IF NOT EXISTS account_cards (bot TEXT PRIMARY KEY, id TEXT NOT NULL, card TEXT NOT NULL)');
  }

  #picks = (): AccountPick[] => this.#o.bots().flatMap((b) => pickOf(this.#o.db, b) ?? []);

  /** Looks every few seconds. */
  tend(): Promise<void> {
    this.#tending = this.#tending.catch(() => {}).then(() => this.#tend());
    return this.#tending;
  }

  async #tend() {
    const { db, cards } = this.#o;
    const picks = this.#picks();
    for (const pick of picks) {
      const { asking } = pick;
      const open = this.#open(pick.bot);
      if (!asking) {
        if (open) await this.#close(pick.bot, this.#settled(open.id, pick));
        continue;
      }
      if (!open) {
        await this.#ask(pick, asking);
        continue;
      }
      const card = this.#card(open.id, pick, asking);
      const json = JSON.stringify(card);
      if (json === open.card || Date.now() - this.#shownAt < (this.#o.refreshMs ?? REFRESH_MS)) continue;
      this.#shownAt = Date.now();
      db.prepare('UPDATE account_cards SET card = ? WHERE id = ?').run(json, open.id);
      await cards.refresh(card);
    }
    // Bots that were asked about and no longer have a backup account.
    const mine = new Set(picks.map((p) => p.bot ?? ''));
    for (const { bot, id } of db.prepare('SELECT bot, id FROM account_cards').all())
      if (!mine.has(String(bot)))
        await this.#close(String(bot), result(String(id), tr`The account settings were changed`, []));
  }

  /** Someone clicked such a card; returns undefined for other cards. */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    if (!card.startsWith(PREFIX)) return undefined;
    const who = pressedBy(this.#o.db, by);
    if (typeof who !== 'string') return who;
    const pick = this.#picks().find((p) => this.#open(p.bot)?.id === card);
    const account = button.startsWith(USE) ? button.slice(USE.length) : '';
    if (!pick?.asking)
      return no(pick ? tr`Not switched: ${this.#nowOf(pick)}` : tr`Not switched: this card was already handled`);
    if (!pick.asking.options.includes(account))
      return no(tr`Not switched: this backup account is not available right now. Choose another one`);
    this.#names.remember(who, by.name);
    pick.use(account, who);
    this.#o.cards.accountReady();
    const done = this.#settled(card, pick);
    void this.tend().catch((e: Error) => console.error(tr`[Accounts] Cannot update the admins' cards: ${e.message}`));
    return { ok: true, text: tr`Switched`, card: done };
  }

  #open(bot: string | undefined): { id: string; card: string } | undefined {
    const r = this.#o.db.prepare('SELECT id, card FROM account_cards WHERE bot = ?').get(bot ?? '');
    return r && { id: String(r.id), card: String(r.card) };
  }

  async #ask(pick: AccountPick, asking: Asking) {
    const { db, cards, admins } = this.#o;
    // While no task is waiting, nobody is disturbed.
    if (!cards.waitingAccount(pick.bot) || Date.now() - this.#sentAt < RESEND_MS) return;
    const people = admins();
    if (!people.length) return;
    const card = this.#card(`${PREFIX}${pick.bot ?? ''}:${Date.now()}`, pick, asking);
    // Recorded before sending: if the service stops halfway, no second card is sent.
    db.prepare('INSERT OR REPLACE INTO account_cards (bot, id, card) VALUES (?, ?, ?)').run(
      pick.bot ?? '',
      card.id,
      JSON.stringify(card),
    );
    this.#shownAt = Date.now();
    if (await cards.tell(card, people)) return;
    db.prepare('DELETE FROM account_cards WHERE id = ?').run(card.id);
    this.#sentAt = Date.now();
  }

  async #close(bot: string | undefined, card: Card) {
    this.#o.db.prepare('DELETE FROM account_cards WHERE bot = ?').run(bot ?? '');
    await this.#o.cards.settle(card);
  }

  #account = (id: string): string => readSettings(this.#o.dataDir)?.accounts?.[id]?.name ?? id;

  /** Which bot; not mentioned if there is only one. */
  #whose({ bot }: AccountPick): string[] {
    if (this.#o.bots().length < 2) return [];
    return [tr`Bot: "${bot ? this.#names.nameOf(`bot:${bot}`) : tr`First bot`}"`];
  }

  #card(id: string, pick: AccountPick, { account, options, said, resetsAt }: Asking): Card {
    return {
      id,
      tone: 'waiting',
      title: tr`The account's quota is used up. Switch accounts?`,
      lines: [
        ...this.#whose(pick),
        tr`Account "${this.#account(account)}": ${said}, resets at ${shortClock(resetsAt)}`,
        tr`Tasks waiting: ${this.#o.cards.waitingAccount(pick.bot)}`,
        ...options.map((x) => tr`Backup account "${this.#account(x)}": ${this.#usage(x)}`),
      ],
      panels: [],
      buttons: options.map((x, i) => ({
        label: tr`Switch to ${this.#account(x)}`,
        value: `${USE}${x}`,
        ...(i ? {} : { style: 'primary' as const }),
      })),
      note: tr`After switching, tasks continue right away with the same model and thinking effort; once the original account resets, new threads use it again. Without switching, tasks wait for the reset.`,
    };
  }

  /** The usage on record; what has already reset is not shown. */
  #usage(account: string): string {
    const now = readPlan(this.#o.db, account);
    const live = now?.windows.filter((x) => !x.resetsAt || x.resetsAt > Date.now()) ?? [];
    if (!now || !live.length) return tr`no usage data yet`;
    const each = live.map((x) => `${[x.models, SPAN_NAMES[x.span]].filter(Boolean).join(' ')} ${percent(x.used)}%`);
    return tr`${each.join(tr`; `)} (updated at ${shortClock(now.at)})`;
  }

  #nowOf(pick: AccountPick): string {
    const { now, first, switched } = pick;
    if (!now)
      return tr`The quota of all accounts is used up; tasks continue automatically after the reset at ${shortClock(pick.soonest().resetsAt)}`;
    if (now === first) return tr`The account "${this.#account(first)}" can be used again`;
    const by = switched?.by ? `${this.#names.nameOf(switched.by)} ` : '';
    return tr`${by} switched to the account "${this.#account(now)}"`;
  }

  #settled(id: string, pick: AccountPick): Card {
    const { now, first } = pick;
    const title = !now
      ? tr`The account's quota is used up`
      : now === first
        ? tr`The account's quota is available again`
        : tr`Switched accounts; tasks continue`;
    return result(id, title, [...this.#whose(pick), this.#nowOf(pick)]);
  }
}

const result = (id: string, title: string, lines: string[]): Card => ({
  ...{ id, title, lines, tone: 'info', panels: [], buttons: [] },
});
