// Common parts of a decision: how to refuse, which headers stay when allowing, and how to add a credential (INV-01,
// INV-02, INV-11).
import type { EgressRequest, EgressVerdict } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { SystemConfig } from './systems.ts';

/**
 * The client's own authorization headers are always removed: there should be no real credential in the sandbox, and one
 * that is there was stolen or is a placeholder (INV-01).
 */
export const CREDENTIAL_HEADERS = [
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'private-token',
  'job-token',
  'cookie',
];

/**
 * Requests with a credential only keep these headers: it may be a superuser account, and platforms have their own names
 * for headers such as "act for someone else" (Sudo) or "change the method" (X-HTTP-Method-Override),
 * which cannot all be listed. The first few are needed by the connection itself and handled by the proxy.
 */
const PLAIN_HEADERS =
  /^(?:host|connection|content-length|transfer-encoding|te|trailer|expect|accept(?:-.+)?|content-(?:type|encoding|language|md5)|user-agent|git-protocol|if-.+|range|cache-control|pragma|x-github-api-version)$/;

/**
 * A decision, with the summary for the log, the name of the added credential, the approval request id and who gave the
 * permission.
 */
export type Judged = { verdict: EgressVerdict; summary: string; credential: string; ticket?: string; by?: string };

export const denied = (reason: string, summary = '', ticket?: string): Judged => ({
  verdict: { action: 'deny', reason: tr`Refused by the Team Harness gateway: ${reason}` },
  summary,
  credential: '',
  ...(ticket ? { ticket } : {}),
});

export const port = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80');

export const hostOf = (url: URL) => `${url.hostname}:${port(url)}`;

/**
 * Which header the credential goes into. A decision can only remove and add headers; there is no way to change the body
 * (INV-11).
 */
export function credentialHeader(s: SystemConfig, value: string, git: boolean): [string, string] {
  if (git) {
    const basic = Buffer.from(`${s.auth?.gitUser ?? 'x-access-token'}:${value}`).toString('base64');
    return ['authorization', `Basic ${basic}`];
  }
  return [(s.auth?.header ?? 'authorization').toLowerCase(), `${s.auth?.prefix ?? 'Bearer '}${value}`];
}

/** Headers to remove from requests with a credential: neither in PLAIN_HEADERS nor listed in the settings. */
export function headersToDrop(s: SystemConfig, headers: Record<string, string>): string[] {
  const extra = (s.headers ?? []).map((h) => h.toLowerCase());
  const sent = Object.keys(headers).map((h) => h.toLowerCase());
  return [...new Set([...CREDENTIAL_HEADERS, ...sent.filter((h) => !PLAIN_HEADERS.test(h) && !extra.includes(h))])];
}

/** The git address of this resource. */
export const gitUrl = (s: SystemConfig, name: string) =>
  `https://${s.git?.startsWith('/') ? s.hosts[0] : ''}${s.git}${name}.git`;

export const noKey = (name: string) =>
  tr`Credential ${name} is not set; ask an admin to run team-harness key set ${name}`;

export function unlisted(req: EgressRequest, url: URL, s: SystemConfig): string {
  const graphql = /graphql$/i.test(url.pathname)
    ? tr`. GraphQL is not supported here (commands such as gh pr create use it); use the REST API instead, for example gh api or curl`
    : '';
  return tr`The connection settings of ${s.name} do not allow ${req.method} ${url.pathname} or its parameters, or the address is written irregularly${graphql}. This does not mean the content does not exist. If you need it, ask an admin to add it`;
}
