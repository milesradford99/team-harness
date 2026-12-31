// Shared by both kinds of database queries: row limit, encrypted connection, and writing results as CSV.

import { tr } from '../../lang/index.ts';
import { csv, env, type Input } from './io.ts';

export const TIMEOUT_MS = 30_000;
const DEFAULT_ROWS = 200;
const MAX_ROWS = 10_000;

export function limitOf(i: Input): number {
  const n = Number(i.limit ?? DEFAULT_ROWS);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ROWS)
    throw new Error(tr`limit must be an integer from 1 to ${MAX_ROWS}`);
  return n;
}

/** This connects to a port forwarded in the sandbox, so the certificate is checked against the original host name. */
export function tls(): false | { servername: string; rejectUnauthorized: boolean } {
  const mode = env('DB_TLS') || 'off';
  if (mode === 'off') return false;
  if (mode !== 'require' && mode !== 'verify') throw new Error(tr`DB_TLS must be off, require or verify`);
  return { servername: env('DB_ADDR').replace(/:\d+$/, ''), rejectUnauthorized: mode === 'verify' };
}

/** One row more than limit means there are rows not shown; this goes to standard error to keep it out of the CSV. */
export function output(columns: string[], rows: unknown[][], limit: number): string {
  if (rows.length > limit)
    console.error(
      tr`Only the first ${limit} rows are returned and there are more. Change this with --limit, or aggregate and filter in SQL.`,
    );
  return csv(columns, rows.slice(0, limit));
}
