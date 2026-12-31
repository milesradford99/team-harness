// Decisions in direct mode (D-86): adds the team's credential when it is sufficient, otherwise lets the request pass
// unchanged with the login on this machine. Nothing is blocked here.
import type { EgressRequest } from '../contracts/index.ts';
import type { Issuers } from './issuers.ts';
import type { SystemConfig } from './systems.ts';
import { CREDENTIAL_HEADERS, type Judged } from './verdict.ts';

/**
 * Whether a team credential can be used: not if none is configured, it was not entered yet, or a read-only one would
 * have to write. Plain requests get no credential.
 */
export function teamKey(s: SystemConfig, access: 'read' | 'write', issuers: Issuers, url: URL): boolean {
  const { keys, issue } = s;
  const some = access === 'write' ? (keys?.write ?? issue) : (keys?.read ?? keys?.write ?? issue);
  return !!some && url.protocol === 'https:' && issuers.missing(s, access) === undefined;
}

/**
 * A request containing this placeholder is not logged in: it is what the agent holds, and git encodes it into Basic.
 */
function isPlaceholder(value: string, placeholder: string): boolean {
  const [, basic = ''] = /^basic\s+(\S+)$/i.exec(value) ?? [];
  return value.includes(placeholder) || Buffer.from(basic, 'base64').toString().includes(placeholder);
}

/** Lets it pass unchanged, only removing the placeholder. login: the request has a login of its own. */
export function ownLogin(req: Pick<EgressRequest, 'headers'>, placeholder: string): Judged & { login: boolean } {
  const auth = Object.entries(req.headers).filter(([k]) => CREDENTIAL_HEADERS.includes(k.toLowerCase()));
  const fake = auth.filter(([, v]) => isPlaceholder(v, placeholder)).map(([k]) => k);
  const verdict = { action: 'allow', ...(fake.length ? { removeHeaders: fake } : {}) } as const;
  return { verdict, summary: 'own', credential: '', login: auth.length > fake.length };
}
