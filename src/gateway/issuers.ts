// Which credential each connected system uses: fixed ones are taken from the secrets file, and where they can be issued
// each time, one with just the right scope is issued (D-54).

import { tr } from '../lang/index.ts';
import { createFeishuApp } from './feishu-app.ts';
import { createGitHubApp, type TokenIssuer } from './github-app.ts';
import type { SystemConfig, Systems } from './systems.ts';

type Secret = (name: string) => string | undefined;

/**
 * Which host the API is on: a different one when git has its own. The `IP:port` of internal systems is only for the
 * sandbox to check addresses; certificates usually only cover the domain.
 */
export function apiBase(s: SystemConfig): string {
  const gitHost = s.git?.startsWith('/') ? undefined : s.git?.slice(0, s.git.indexOf('/'));
  return `https://${s.hosts.find((h) => h !== gitHost) ?? s.hosts[0]}${s.api ?? ''}`;
}

const fixedKey = (s: SystemConfig, access: 'read' | 'write') =>
  access === 'write' ? s.keys?.write : (s.keys?.read ?? s.keys?.write);

export class Issuers {
  readonly #secret: Secret;
  readonly #kept = new Map<string, TokenIssuer>();

  constructor(secret: Secret) {
    this.#secret = secret;
  }

  /** How to issue credentials if this system can do so each time; undefined for those with fixed credentials. */
  of(s: SystemConfig): TokenIssuer | undefined {
    const { issue } = s;
    if (!issue) return undefined;
    const api = apiBase(s);
    const id = JSON.stringify([api, issue]);
    const old = this.#kept.get(id);
    if (old) return old;
    const secret = () => this.#secret(issue.key);
    const made =
      issue.kind === 'feishu-app'
        ? createFeishuApp({ api, id: issue.id, secret })
        : createGitHubApp({ api, id: issue.id, privateKey: secret });
    this.#kept.set(id, made);
    return made;
  }

  /**
   * The name of the credential (or the private key for issuing) this system needs for reading or writing but that was
   * not entered yet; undefined if all are there or none is needed.
   */
  missing(s: SystemConfig, access: 'read' | 'write'): string | undefined {
    const name = s.issue?.key ?? fixedKey(s, access);
    return name !== undefined && !this.#secret(name) ? name : undefined;
  }

  /**
   * The credential for reading or writing this resource, and its name in the records; undefined if the system needs
   * none.
   */
  async key(s: SystemConfig, resource: string, access: 'read' | 'write') {
    const issuer = this.of(s);
    if (issuer)
      return { name: tr`issued by ${s.issue?.key} (${access})`, value: await issuer.token([resource], access) };
    const name = fixedKey(s, access);
    if (name === undefined) return undefined;
    const value = this.#secret(name);
    if (!value) throw new Error(tr`Credential ${name} is not set`);
    return { name, value };
  }

  /**
   * A repository the service itself pushes to (the Harness repository): if the address belongs to a system that can
   * issue credentials, issues one that can only push to it; otherwise returns undefined.
   */
  async pushToken(systems: Systems, url: string): Promise<string | undefined> {
    const u = new URL(url);
    const s = systems
      .list()
      .find(
        (x) =>
          x.issue?.kind === 'github-app' && !x.off && x.hosts.some((h) => h === u.host || h === `${u.hostname}:443`),
      );
    const repo = u.pathname.replace(/^\/|\/$/g, '').replace(/\.git$/, '');
    return s && this.of(s)?.token([repo.toLowerCase()], 'push');
  }
}
