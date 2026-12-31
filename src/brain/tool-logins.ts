// Tokens from signing in to a tool (D-97): looks how long one is still valid before use and renews it when it is about
// to expire; if the other side no longer accepts it, that is recorded until an admin signs in again.
// The service, the admin console and the command line are separate processes, and a refresh token is replaced on every
// use: if two renew at the same time, the other side takes it for theft and revokes the whole authorization.
// So renewing, saving and removing first take a lock in the database and read it again once they have it.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import type { LoginFiles } from '../config/index.ts';
import type { ToolLogin } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { LoginLost, type LoginTokens, renewLogin, revokeLogin, type Tool, ToolStore } from '../tools/index.ts';

/** The time left has to be enough for one call; tokens with a short life are renewed when a quarter is left. */
const SPARE_MS = 5 * 60_000;
/**
 * A renewal makes at most one request and fails after 15 seconds without a result; if the process holding the lock
 * exits, someone else can take over after this long.
 */
const LEASE_MS = 60_000;
/**
 * Renews at least once a day: some authorizations lapse when idle, and one revoked by the other side is noticed the
 * same day instead of when someone needs it.
 */
const IDLE_MS = 24 * 3600_000;
/** If renewing failed, tries again after this long. */
const RETRY_MS = 3600_000;

/** The other side did not get the revocation, or does not offer one. */
export const NOT_REVOKED = tr`The other side could not be told to revoke the authorization. Remove Team Harness in its settings.`;

const urlOf = (t: Tool) => (t.mcp && 'url' in t.mcp ? t.mcp.url : undefined);

/**
 * Why a tool that needs signing in cannot be used now. If the declaration changed the address, the earlier sign-in no
 * longer counts: the token is only sent to the service it was issued by (INV-22).
 */
export function loginProblem(files: LoginFiles, t: Tool): string | undefined {
  if (!t.login) return undefined;
  let l: ToolLogin | undefined;
  try {
    l = files.get(t.name);
  } catch (e) {
    return tr`Cannot read the sign-in: ${(e as Error).message.replace(/[。.]$/, '')}`;
  }
  if (!l) return tr`Nobody has signed in yet`;
  if (l.server !== urlOf(t)) return tr`The sign-in no longer applies because the address of the service has changed`;
  return l.lost === undefined ? undefined : tr`The sign-in is no longer valid (${l.lost})`;
}

export class ToolLogins implements LoginTokens {
  readonly #db: DatabaseSync;
  readonly #files: LoginFiles;
  readonly #tried = new Map<string, number>();

  constructor(db: DatabaseSync, files: LoginFiles) {
    this.#db = db;
    this.#files = files;
    db.exec(
      'CREATE TABLE IF NOT EXISTS login_locks (name TEXT PRIMARY KEY, owner TEXT NOT NULL, until INTEGER NOT NULL)',
    );
  }

  problem = (t: Tool): string | undefined => loginProblem(this.#files, t);

  async token(t: Tool, refused?: string): Promise<string> {
    const now = this.#usable(t);
    if (now.access !== refused && !due(now)) return now.access;
    return this.#locked(t.name, async () => {
      const l = this.#usable(t);
      // Someone else renewed it while this one waited for the lock.
      if (l.access !== refused && !due(l)) return l.access;
      const valid = l.access !== refused && (l.until === undefined || l.until > Date.now());
      try {
        return (await this.#renew(t, l)).access;
      } catch (e) {
        if (valid && !(e instanceof LoginLost && l.refresh)) return l.access;
        if (e instanceof LoginLost)
          throw new Error(
            tr`The sign-in is no longer valid (${e.message}); ask an admin to sign in under "External tools" in the admin console`,
          );
        throw new Error(tr`The sign-in cannot be renewed right now, try again later: ${(e as Error).message}`);
      }
    });
  }

  #usable(t: Tool): ToolLogin {
    const problem = this.problem(t);
    const l = problem === undefined ? this.#files.get(t.name) : undefined;
    if (!l) throw new Error(tr`${problem}; ask an admin to sign in under "External tools" in the admin console`);
    return l;
  }

  /**
   * Only called while holding the lock. Saved before use: if the new refresh token is lost, the old one no longer works
   * either.
   */
  async #renew(t: Tool, l: ToolLogin): Promise<ToolLogin> {
    try {
      const next = await renewLogin(t, l);
      this.#files.save(t.name, next);
      return next;
    } catch (e) {
      const over = l.refresh || l.until === undefined || l.until <= Date.now();
      if (e instanceof LoginLost && over) this.#files.save(t.name, { ...l, lost: e.message });
      throw e;
    }
  }

  /**
   * Signed in. Tells the other side to revoke the replaced one; each sign-in is registered on its own, so the new one
   * is not affected.
   */
  async save(name: string, login: ToolLogin): Promise<void> {
    const old = await this.#locked(name, async () => {
      const had = this.#read(name);
      this.#files.save(name, login);
      return had;
    });
    if (old && !old.lost) await revokeLogin(old);
  }

  /**
   * No longer used: tells the other side to revoke it and deletes the file. Returns false if that failed and an admin
   * has to revoke it there.
   */
  async forget(name: string): Promise<boolean> {
    if (!this.#files.names().includes(name)) return true;
    return this.#locked(name, async () => {
      const l = this.#read(name);
      this.#files.remove(name);
      return !l || l.lost !== undefined || revokeLogin(l);
    });
  }

  #read(name: string): ToolLogin | undefined {
    try {
      return this.#files.get(name);
    } catch {
      return undefined;
    }
  }

  /**
   * The service comes by every now and then: renews what is due and removes what belongs to tools that are gone or use
   * a token now.
   */
  async tend(): Promise<void> {
    // Looks at the files before the tools: signing in enables the tool first and saves the file after, so the other
    // order would take one just saved for an orphan.
    const names = this.#files.names();
    const tools = new Map(new ToolStore(this.#db).list().map((e) => [e.tool.name, e.tool]));
    for (const name of names) {
      const t = tools.get(name);
      if (!t?.login) {
        await this.forget(name);
        continue;
      }
      if (this.problem(t) !== undefined || Date.now() - (this.#tried.get(name) ?? 0) < RETRY_MS) continue;
      const idle = (l: ToolLogin | undefined) => !!l?.refresh && Date.now() - l.renewed > IDLE_MS;
      if (!idle(this.#read(name))) continue;
      this.#tried.set(name, Date.now());
      await this.#locked(name, async () => {
        const l = this.#read(name);
        if (l && !l.lost && idle(l)) await this.#renew(t, l).catch(() => {});
      });
    }
  }

  async #locked<T>(name: string, work: () => Promise<T>): Promise<T> {
    const owner = randomUUID();
    const take = this.#db.prepare(
      `INSERT INTO login_locks (name, owner, until) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, until = excluded.until WHERE until < ?`,
    );
    // Waits at most until the previous holder's lease ends, so it always gets it and never waits forever.
    while (!take.run(name, owner, Date.now() + LEASE_MS, Date.now()).changes) await wait(100);
    try {
      return await work();
    } finally {
      this.#db.prepare('DELETE FROM login_locks WHERE name = ? AND owner = ?').run(name, owner);
    }
  }
}

function due({ until, renewed }: ToolLogin): boolean {
  if (until === undefined) return false;
  return until - Date.now() < Math.min(SPARE_MS, (until - renewed) / 4);
}
