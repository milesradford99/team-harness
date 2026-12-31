// Splits a database connection string (postgresql://, mysql://, or with jdbc:) into the items of the form. Only used
// once when saving; the string itself is not stored.
import { tr } from '../../lang/index.ts';

/**
 * Each spells it differently, but all of them say whether to encrypt and whether to check the certificate. If not
 * given, it is chosen in the form.
 */
const TLS: Record<string, string> = {
  ...{ disable: 'off', disabled: 'off', false: 'off' },
  ...{ require: 'require', required: 'require', true: 'require' },
  ...{ 'verify-ca': 'verify', 'verify-full': 'verify', verify_ca: 'verify', verify_identity: 'verify' },
};

const plain = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    throw new Error(tr`Special characters in the connection string must be escaped, for example % as %25`);
  }
};

/** Throws if it is not recognized. The error leaves out the connection string, which contains the password. */
export function readDatabaseUrl(text: string, schemes: string[], port: number): Record<string, string> {
  const url = text.trim().replace(/^jdbc:/i, '');
  const scheme = /^([a-z][\w+]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  if (!scheme || !schemes.includes(scheme)) throw new Error(tr`The connection string must start with ${schemes[0]}://`);
  const u = URL.canParse(url) ? new URL(url) : undefined;
  if (!u?.hostname || u.hostname.includes(','))
    throw new Error(
      tr`The connection string is not recognized: it must name a single host, and characters such as /, ? and # in the password must be escaped`,
    );
  const q = u.searchParams;
  const tls = q.get('sslmode') ?? q.get('ssl-mode') ?? q.get('ssl') ?? '';
  const all = {
    DB: `${u.hostname}:${u.port || port}`,
    DB_NAME: plain(u.pathname.slice(1)),
    DB_USER: plain(u.username) || (q.get('user') ?? ''),
    DB_PASSWORD: plain(u.password) || (q.get('password') ?? ''),
    DB_TLS: TLS[tls.toLowerCase()] ?? '',
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v));
}
