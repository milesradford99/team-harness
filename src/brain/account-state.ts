// Three things to remember when switching accounts (D-105): which account is used up and when it resets; which one a
// bot has switched to; and in which account each session's conversation is.
// All in the database, shared by the service and the web pages: after switching in the admin console the service uses
// the new one at once, without a restart.
import type { DatabaseSync } from 'node:sqlite';
import type { PlanLimit } from '../contracts/index.ts';

const HOUR = 3600_000;
/**
 * If it cannot tell when it resets, the length of the shortest quota window counts: too early only means asking once
 * more, too late means waiting for nothing.
 */
const UNKNOWN_MS = 5 * HOUR;
/**
 * Used again only a little after the reset: some only tell the minute, and the two clocks may differ a bit
 * (session/retries.ts does the same).
 */
const GRACE_MS = 60_000;

const create = (db: DatabaseSync) =>
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_spent (
      account TEXT NOT NULL,
      models TEXT NOT NULL,
      said TEXT NOT NULL,
      resets_at INTEGER NOT NULL,
      PRIMARY KEY (account, models)
    );
    CREATE TABLE IF NOT EXISTS account_used (bot TEXT PRIMARY KEY, account TEXT NOT NULL, instead TEXT NOT NULL, until INTEGER, by TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session_accounts (session_key TEXT PRIMARY KEY, account TEXT NOT NULL);
  `);

/** An account is used up. */
export interface SpentNow {
  /** Such as "The 5-hour quota of the Claude account is used up". */
  said: string;
  resetsAt: number;
}

/**
 * A quota that covers only some models affects only bots using those. If the name does not match the model in use, it
 * is recorded for this model, so it is not asked again right away.
 */
export function noteSpent(db: DatabaseSync, account: string, model: string, said: string, limit: PlanLimit) {
  create(db);
  const { models = '', resetsAt = Date.now() + UNKNOWN_MS } = limit;
  const scope = !models || covers(models, model) ? models : model;
  db.prepare('INSERT OR REPLACE INTO account_spent VALUES (?, ?, ?, ?)').run(account, scope, said, resetsAt);
}

const covers = (models: string, model: string) => !models || model.toLowerCase().includes(models.toLowerCase());

/**
 * Why this account cannot use this model right now; if several windows are used up, the one that resets last counts.
 */
export function spentNow(db: DatabaseSync, account: string, model = ''): SpentNow | undefined {
  create(db);
  const rows = db
    .prepare('SELECT models, said, resets_at FROM account_spent WHERE account = ? AND resets_at > ? ORDER BY resets_at')
    .all(account, Date.now() - GRACE_MS);
  const last = rows.findLast((r) => covers(String(r.models), model));
  return last && { said: String(last.said), resetsAt: Number(last.resets_at) };
}

/**
 * The quota is back, or someone else signed in: it no longer counts as used up. What replaced it no longer applies
 * either, and it asks again next time.
 */
export function clearSpent(db: DatabaseSync, account: string, model?: string) {
  create(db);
  const rows = db.prepare('SELECT models FROM account_spent WHERE account = ?').all(account);
  const gone = rows.map((r) => String(r.models)).filter((m) => model === undefined || covers(m, model));
  if (!gone.length) return;
  for (const m of gone) db.prepare('DELETE FROM account_spent WHERE account = ? AND models = ?').run(account, m);
  db.prepare('DELETE FROM account_used WHERE instead = ? AND until IS NOT NULL').run(account);
}

/**
 * Which account a bot has switched to. until: when the first choice resets and it goes back; missing if it was switched
 * while the first choice still had quota, in which case it stays.
 */
export interface UsedNow {
  account: string;
  until: number | undefined;
  /** Who switched; empty if it was automatic. */
  by: string;
}

const keyOf = (bot: string | undefined) => bot ?? '';

export function usedNow(db: DatabaseSync, bot: string | undefined): UsedNow | undefined {
  create(db);
  const r = db.prepare('SELECT account, until, by FROM account_used WHERE bot = ?').get(keyOf(bot));
  if (!r) return undefined;
  const until = r.until === null ? undefined : Number(r.until);
  if (until !== undefined && until + GRACE_MS <= Date.now()) return undefined;
  return { account: String(r.account), until, by: String(r.by) };
}

/** An empty used switches back to the first choice. instead: which first choice it replaces. */
export function useAccount(db: DatabaseSync, bot: string | undefined, instead: string, used: UsedNow | undefined) {
  create(db);
  if (!used) return db.prepare('DELETE FROM account_used WHERE bot = ?').run(keyOf(bot));
  const { account, until = null, by } = used;
  const sql = 'INSERT OR REPLACE INTO account_used (bot, account, instead, until, by) VALUES (?, ?, ?, ?, ?)';
  return db.prepare(sql).run(keyOf(bot), account, instead, until, by);
}

/**
 * In which account this session's conversation is; missing if never recorded (no registered account, or from before the
 * update).
 */
export function sessionAccount(db: DatabaseSync, sessionKey: string): string | undefined {
  create(db);
  const r = db.prepare('SELECT account FROM session_accounts WHERE session_key = ?').get(sessionKey);
  return r && String(r.account);
}

export function setSessionAccount(db: DatabaseSync, sessionKey: string, account: string | undefined) {
  create(db);
  if (account === undefined) db.prepare('DELETE FROM session_accounts WHERE session_key = ?').run(sessionKey);
  else db.prepare('INSERT OR REPLACE INTO session_accounts VALUES (?, ?)').run(sessionKey, account);
}
