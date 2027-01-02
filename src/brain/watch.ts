// Watches several things and tells all admins in a private message: drafts of connection configurations and server-side
// tools in the Harness repository, changes to those configurations, tools and lasting access
// (D-57, D-60, D-79), problems with the network line or model logins, and credentials and sign-ins about to expire
// (D-77, D-97).
// Changes are read from the records in the database, whether made on a card or with a command on the machine; those
// made while the brain was not running are caught up at the next start.
import type { DatabaseSync } from 'node:sqlite';
import type { Secrets, ToolFiles } from '../config/index.ts';
import type { Card, HarnessRepo, Identity, PressResult, TextFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { AccessChanges, Grants } from '../policy/index.ts';
import type { Drafts } from './drafts.ts';
import { expiring, loginsEnding } from './key-expiry.ts';
import type { Alarm } from './line.ts';
import { SystemNotices } from './notices.ts';
import type { ProblemWatch } from './problem-watch.ts';
import type { ToolDrafts } from './tool-drafts.ts';
import { ToolLogins } from './tool-logins.ts';
import { ToolNotices } from './tool-notices.ts';

const TICK_MS = 2000;
/** If nobody starts a new thread, looks for new drafts in the Harness repository after this long. */
const REFRESH_MS = 5 * 60_000;
/** How often to look for credentials about to expire. */
const EXPIRY_MS = 3600_000;
/**
 * How often to look at sign-ins: renewing them, and whether they still work. The tool cannot be used without one, so
 * this has to be said early.
 */
const LOGIN_MS = 60_000;

export interface WatchOptions {
  db: DatabaseSync;
  /** Drafts only exist with a Harness repository; it can be replaced while running, so it is asked for when needed. */
  harness: () =>
    | {
        repo: HarnessRepo & { drafts(): Promise<TextFile[]>; tools(): Promise<ToolFiles[]> };
        drafts: Drafts;
        tools: ToolDrafts;
      }
    | undefined;
  /** Only sends private messages to people on this channel. */
  channel: string;
  send: (card: Card, people: string[]) => Promise<unknown>;
  replace: (card: Card) => Promise<unknown>;
  secrets: Secrets;
  /** How often to look at the sign-ins; only tests change this. */
  loginEveryMs?: number | undefined;
  /** Other things to tell the admins (network line, model logins); emptied when taken. */
  alarms: Alarm[];
  /** Looks whether there is an account to ask the admins about (D-105). */
  accounts: { tend(): Promise<void> };
  /** Whether problems of the service should be analyzed now (D-136). */
  problems: Pick<ProblemWatch, 'tend' | 'press'>;
  /** A group was enabled, or in direct mode someone was authorized. */
  opened: (key: string) => void;
  /** Someone waiting for an approval got lasting access in the meantime and need not wait any longer (D-112). */
  met: (ticket: string) => void;
  log: (msg: string) => void;
}

export class Watch {
  readonly #o: WatchOptions;
  readonly #access: AccessChanges;
  readonly #sources: Record<string, SystemNotices | AccessChanges | ToolNotices>;
  #timer: NodeJS.Timeout | undefined;
  #refreshed = Date.now();
  #expiryAt = 0;
  /**
   * Up to which change of access the waiting requests were checked; access may also be granted while the service is not
   * running, so it looks once after startup.
   */
  #metAt = -1;
  #loginAt = 0;
  readonly #logins: ToolLogins;
  /** Drafts have to be compared again: the repository was fetched, or the configuration in effect changed. */
  #dirty = true;

  constructor(o: WatchOptions) {
    this.#o = o;
    this.#access = new AccessChanges(o.db);
    this.#logins = new ToolLogins(o.db, o.secrets.logins);
    this.#sources = { system: new SystemNotices(o.db), access: this.#access, tools: new ToolNotices(o.db) };
    o.db.exec('CREATE TABLE IF NOT EXISTS notice_cursors (source TEXT PRIMARY KEY, id INTEGER NOT NULL)');
    // Everything before the first start was set up during installation and needs no notice.
    for (const [name, s] of Object.entries(this.#sources)) {
      o.db.prepare('INSERT INTO notice_cursors (source, id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(name, s.last());
    }
  }

  /** The Harness repository was replaced, or a new thread started and it has just been fetched. */
  refreshed = () => {
    this.#refreshed = Date.now();
    this.#dirty = true;
  };

  start() {
    const next = () => {
      this.#timer = setTimeout(async () => {
        await this.#tick().catch((e: Error) => this.#o.log(tr`Cannot notify the admins: ${e.message}`));
        if (this.#timer) next();
      }, TICK_MS);
    };
    next();
  }

  stop() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** A card for a draft or a notice was clicked; returns undefined for other cards. */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    const harness = this.#o.harness();
    const r =
      harness?.drafts.press(card, button, by) ??
      harness?.tools.press(card, button, by) ??
      this.#o.problems.press(card, button, by);
    return (
      r ??
      Object.values(this.#sources).reduce<PressResult | undefined>((a, s) => a ?? s.press(card, button, by), undefined)
    );
  }

  async #tick() {
    const { db } = this.#o;
    const harness = this.#o.harness();
    for (const [name, s] of Object.entries(this.#sources)) {
      const seen = Number(db.prepare('SELECT id FROM notice_cursors WHERE source = ?').get(name)?.id);
      const last = s.last();
      if (last === seen) continue;
      if (name !== 'access') this.#dirty = true;
      if (name === 'access') this.#access.opened(seen).forEach(this.#o.opened);
      const notices = s.notices(seen);
      // Recorded before sending: if the brain goes away halfway, losing one is better than sending it again at every
      // start.
      db.prepare('UPDATE notice_cursors SET id = ? WHERE source = ?').run(last, name);
      for (const n of notices) await this.#o.send(n.card, this.#near(n.people));
    }
    this.#met();
    await this.#o.accounts.tend();
    await this.#alarms();
    await this.#o.problems.tend();
    if (!harness) return;
    if (Date.now() - this.#refreshed > REFRESH_MS) {
      this.refreshed();
      const problem = await harness.repo.refresh();
      if (problem) this.#o.log(tr`Cannot sync the Harness repository: ${problem}`);
    }
    if (!this.#dirty) return;
    this.#dirty = false;
    const admins = this.#near(new Grants(db, 'brain').admins());
    const found = [harness.drafts.check(await harness.repo.drafts()), harness.tools.check(await harness.repo.tools())];
    for (const { ask, stale } of found) {
      for (const card of stale) await this.#o.replace(card);
      for (const card of ask) await this.#o.send(card, admins);
    }
  }

  #met() {
    const last = this.#access.last();
    if (last === this.#metAt) return;
    this.#metAt = last;
    this.#access.met().forEach(this.#o.met);
  }

  async #alarms() {
    const { db, secrets, alarms } = this.#o;
    const looked = Date.now() - this.#loginAt > (this.#o.loginEveryMs ?? LOGIN_MS);
    if (looked) {
      this.#loginAt = Date.now();
      await this.#logins.tend();
    }
    const admins = this.#near(new Grants(db, 'brain').admins());
    // Without an admin they are kept and told once one is named.
    if (!admins.length) return;
    if (looked) alarms.push(...loginsEnding(db, secrets.logins));
    if (Date.now() - this.#expiryAt > EXPIRY_MS) {
      this.#expiryAt = Date.now();
      alarms.push(...expiring(db, secrets.list()));
    }
    let seq = 0;
    for (const { bad, title, line, lines } of alarms.splice(0)) {
      const body = lines?.length ? lines : [line];
      const card = { id: `alarm:${Date.now()}-${++seq}`, tone: bad ? 'failed' : 'done', title, lines: body } as const;
      await this.#o.send({ ...card, panels: [], buttons: [] }, admins);
    }
  }

  #near = (people: string[]) => people.filter((p) => p.startsWith(`${this.#o.channel}:`));
}
