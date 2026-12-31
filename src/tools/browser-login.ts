// Exit codes of browser commands (D-93): 78 means the website wants verification; 77 usually means not logged in, but
// on some websites the login is still valid and a single API answered 401/403.
// On 77, check the matching login first; if it is still there, this does not count as logged out and admins are not
// notified.

import { tr } from '../lang/index.ts';
import type { Ran } from './run.ts';
import type { Login } from './vendors/builtin.ts';

const NEEDS_LOGIN = 77;
const BLOCKED = 78;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Which logins this command belongs to: those made for this very subcommand first, otherwise the main login, which
 * names no commands.
 */
function matchLogins(logins: Login[], action: string): Login[] {
  const own = logins.filter((l) => l.commands?.includes(action));
  return own.length ? own : logins.filter((l) => !l.commands?.length);
}

/** What a failed browser command means: login needed, verification needed, or the website refused just this request. */
export async function judgeBrowser(o: {
  site: string;
  label?: string | undefined;
  words: string[];
  code: number;
  logins: Login[];
  told: Ran;
  run: (words: string[]) => Promise<Pick<Ran, 'ok' | 'blocked'>>;
}): Promise<Ran> {
  const { site, label, words, code, logins, told, run } = o;
  const blocked = code === BLOCKED;
  if (!blocked && code !== NEEDS_LOGIN) return told;
  const matched = matchLogins(logins, words[1] ?? '');
  const checks = matched.map((l) => l.check);
  const name = matched[0]?.label ?? label ?? site;
  const login = { login: name };
  // For commands that check the login themselves, failing means not logged in; a pure verification request counts as
  // stopped right away.
  if (blocked || !checks.length || checks.some((c) => same(c, words))) return { ...told, ...login, blocked };
  for (const c of checks) {
    const r = await run(c);
    if (!r.ok) return { ...told, ...login, blocked: !!r.blocked };
  }
  return {
    ok: false,
    text: tr`${name} refused this request, but the login is fine. The website may have limited this access, the content may not be visible, or the command may be unavailable for now. Try again later or look it up another way.`,
    bytes: told.bytes,
    why: tr`${name} refused this request, but the login is fine`,
  };
}
