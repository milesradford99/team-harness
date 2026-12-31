// The brain's data directory: database, credentials and configuration. The brain process (main.ts) and the commands on
// the machine (cli.ts) open the same one.
import { mkdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Secrets } from '../config/index.ts';
import { MAX_DATA_DIR } from '../executor/index.ts';
import { createSystems, Issuers } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';

export { DEFAULT_DATA_DIR } from './data-dir.ts';

/** How someone typing commands on the machine is written in the change records. */
export const cliUser = () => `cli:${userInfo().username}`;

/**
 * The configuration or environment is wrong and starting again does not help: exits with code 2, so systemd does not
 * restart it over and over (service.ts).
 */
export class SetupError extends Error {}

export interface State {
  dataDir: string;
  db: DatabaseSync;
  secrets: Secrets;
}

/**
 * Whether the data directory can be used; each of these makes sessions hang or fail to start with errors that are hard
 * to understand.
 */
export function dataDirProblem(dataDir: string): string | undefined {
  if (process.getuid?.() === 0) {
    return tr`Cannot run as root. Use an ordinary system user, and always the same one for team-harness commands.`;
  }
  const bytes = Buffer.byteLength(dataDir);
  if (bytes > MAX_DATA_DIR) {
    return tr`The path of the data directory is too long (${bytes} bytes, limit ${MAX_DATA_DIR} bytes). Use a shorter one.`;
  }
  if (/^\/tmp(\/|$)/.test(dataDir)) {
    return tr`The data directory cannot be under /tmp. Use another directory.`;
  }
  return undefined;
}

export function openState(dir: string): State {
  const dataDir = resolve(dir);
  const problem = dataDirProblem(dataDir);
  if (problem) throw new SetupError(problem);
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(resolve(dataDir, 'brain.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const secrets = new Secrets(dataDir);
  // If it is wrong, that is said at startup; if it is broken while running, requests that need credentials are refused
  // and the brain does not exit.
  try {
    secrets.list();
  } catch (e) {
    throw new SetupError((e as Error).message);
  }
  return { dataDir, db, secrets };
}

export type HarnessToken = () => Promise<string | undefined>;

/**
 * The token for the Harness repository: uses harness if it was entered; otherwise, if the repository is on a platform
 * connected with a GitHub App, issues one that can only push to it.
 */
export function harnessToken(
  { db, secrets }: State,
  url: string,
  issuers = new Issuers(secrets.forGateway),
): HarnessToken {
  return async () => secrets.get('harness') ?? (await issuers.pushToken(createSystems(db), url));
}
