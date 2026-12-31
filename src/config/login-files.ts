// Results of signing in (D-97): one file per tool in <data directory>/logins/, readable only by the service's account.
// Not in secrets.json: an older version that meets an unknown entry cannot read any of it, so after a rollback all
// other credentials would stop working too.
// Not in the database: refresh tokens change with every use, and restoring an old database backup would use a void one,
// for which the other side might revoke the whole authorization.
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolLogin } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { readPrivateJson, writePrivateJson } from './files.ts';

const TEXTS = ['server', 'issuer', 'tokenUrl', 'access'] as const;

export class LoginFiles {
  readonly #dir: string;

  constructor(dataDir: string) {
    this.#dir = join(dataDir, 'logins');
  }

  #file(name: string) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(tr`The tool name ${name} is not valid.`);
    return join(this.#dir, `${name}.json`);
  }

  /**
   * Read anew every time: the service and the admin console are two processes, and the other one may have just
   * refreshed it. A broken file throws and only affects this tool.
   */
  get(name: string): ToolLogin | undefined {
    const file = this.#file(name);
    const v = readPrivateJson(file) as Partial<ToolLogin> | undefined;
    if (!v) return undefined;
    if (TEXTS.some((k) => typeof v[k] !== 'string') || typeof v.client?.id !== 'string')
      throw new Error(tr`The content of the file ${file} is wrong.`);
    return v as ToolLogin;
  }

  save(name: string, login: ToolLogin) {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    writePrivateJson(this.#file(name), login);
  }

  remove(name: string) {
    rmSync(this.#file(name), { force: true });
  }

  /** Which sign-in it is, 0 if the content is broken; whether a reminder was sent is recorded by this. */
  signedAt(name: string): number {
    try {
      return this.get(name)?.at ?? 0;
    } catch {
      return 0;
    }
  }

  names(): string[] {
    if (!existsSync(this.#dir)) return [];
    return readdirSync(this.#dir).flatMap((f) => (f.endsWith('.json') ? [f.slice(0, -'.json'.length)] : []));
  }
}
