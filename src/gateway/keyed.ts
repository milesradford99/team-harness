// Requests that need a credential: first asks for permission, then fetches or issues one that is just sufficient, and
// explains why if that is impossible (D-54).
import type { Authorizer, EgressRequest, Need, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Issuers } from './issuers.ts';
import type { Match } from './match.ts';
import type { SystemConfig } from './systems.ts';
import { credentialHeader, denied, headersToDrop, hostOf, type Judged, noKey, unlisted } from './verdict.ts';

/** Which headers to remove when letting a request pass, and which credential was used. */
export interface Passing {
  removeHeaders: string[];
  credential: string;
}

/** The gateway's only way out for allowed requests (gateway.ts). Without what, the permission was already checked. */
export type Allow = (req: EgressRequest, url: URL, what: Need | undefined, summary: string, a: Passing) => Judged;

export class Keyed {
  readonly #issuers: Issuers;
  readonly #authorizer: Authorizer;
  readonly #allow: Allow;

  constructor(issuers: Issuers, authorizer: Authorizer, allow: Allow) {
    this.#issuers = issuers;
    this.#authorizer = authorizer;
    this.#allow = allow;
  }

  /**
   * A registered resource: adds the credential if permitted. Permission is asked before issuing, so requests without
   * permission never make the service send anything out.
   */
  async judge(req: EgressRequest, url: URL, s: SystemConfig, m: Match, ref: ResourceRef): Promise<Judged> {
    const summary = `${m.access} ${ref.system}/${ref.name}`;
    if (m.access === 'write' && s.keys?.read && !s.keys.write) {
      return denied(tr`${s.name} only has a read-only credential and cannot be written`, summary);
    }
    const missing = this.#issuers.missing(s, m.access);
    if (missing) return denied(noKey(missing), summary);
    // Adding a credential to plain HTTP means putting it on the wire for anyone to read (srt refuses to add headers to
    // plain requests too).
    if ((s.keys || s.issue) && url.protocol !== 'https:') {
      return denied(
        tr`${hostOf(url)} uses plain HTTP, and the gateway does not add credentials to plain requests; use HTTPS instead`,
        summary,
      );
    }
    const j = this.#allow(req, url, { kind: 'resource', ref, access: m.access }, summary, {
      removeHeaders: headersToDrop(s, req.headers),
      credential: '',
    });
    return this.#withKey(j, s, m.git, () => this.#issuers.key(s, ref.name, m.access));
  }

  /** Adds the credential to an allowed request; refuses it instead if no credential can be obtained, and says why. */
  async #withKey(j: Judged, s: SystemConfig, git: boolean, take: () => ReturnType<Issuers['key']>): Promise<Judged> {
    if (j.verdict.action === 'deny') return j;
    let key: Awaited<ReturnType<Issuers['key']>>;
    try {
      key = await take();
    } catch (e) {
      return denied(
        tr`Cannot obtain the credential of ${s.name}: ${(e as Error).message}. Contact an admin`,
        j.summary,
      );
    }
    if (!key) return j;
    return {
      ...j,
      verdict: { ...j.verdict, setHeaders: [credentialHeader(s, key.value, git)] },
      credential: key.name,
    };
  }

  /**
   * GraphQL does not show which repository it touches or whether it reads or writes. Issues a credential whose scope is
   * exactly the permissions of this turn, so that the platform blocks anything beyond (D-54):
   * if some repositories can be written, only those, with write access; otherwise the ones this group can read,
   * read-only. One credential cannot be "write this, only read that".
   */
  async graphql(req: EgressRequest, url: URL, s: SystemConfig): Promise<Judged> {
    const issuer = this.#issuers.of(s);
    if (!issuer?.repositories || url.protocol !== 'https:') return denied(unlisted(req, url, s));
    const missing = this.#issuers.missing(s, 'read');
    if (missing) return denied(noKey(missing), 'graphql');
    let all: string[];
    try {
      all = await issuer.repositories();
    } catch (e) {
      return denied(
        tr`Cannot obtain the credential of ${s.name}: ${(e as Error).message}. Contact an admin`,
        'graphql',
      );
    }
    const can = (access: 'read' | 'write') =>
      all.flatMap((name) => {
        const g = this.#authorizer.grounds(req, { system: s.name, name }, access);
        return g ? [{ name, ...g }] : [];
      });
    const writable = can('write');
    const access = writable.length ? 'write' : 'read';
    const usable = writable.length ? writable : can('read');
    const repos = usable.map((r) => r.name);
    const summary = `graphql ${access} ${repos.join(' ')}`;
    if (!repos.length) return denied(tr`This group has no readable repository on ${s.name}`, 'graphql');
    if (new Set(repos.map((r) => r.split('/')[0])).size > 1) {
      return denied(
        tr`The repositories involved belong to several organizations, so no single token can be issued; use the REST API instead, for example gh api`,
        summary,
      );
    }
    const allowed = this.#allow(req, url, undefined, summary, {
      removeHeaders: headersToDrop(s, req.headers),
      credential: '',
    });
    const union = (of: (string | undefined)[]) => [...new Set(of.filter(Boolean))].join(tr`, `);
    const from = { by: union(usable.map((r) => r.by)), ticket: union(usable.map((r) => r.ticket)) };
    return this.#withKey({ ...allowed, ...from }, s, false, async () => ({
      name: tr`issued by ${s.issue?.key} (${access})`,
      value: await issuer.token(repos, access),
    }));
  }
}
