// Code platforms without a credential in direct mode (D-86): uses this machine's own git login and really connects to
// each repository once. Shared by the setup wizard and the self-check.
import { tryRepo } from '../config/index.ts';
import { gitUrl, type SystemConfig } from '../gateway/index.ts';
import { plural, tr } from '../lang/index.ts';

/** Code platforms without a credential. Their private repositories cannot be used in sandbox mode. */
export const usesOwnLogin = (s: SystemConfig): boolean => s.git !== undefined && !s.keys && !s.issue;

/** Those registered as a group (`shop/*`) have no specific name to try. */
export async function checkOwnRepos(s: SystemConfig): Promise<{ good: string; problems: string[] }> {
  const named = [...s.resources, ...(s.sensitive ?? [])].filter((r) => !r.endsWith('/*'));
  const tried = await Promise.all(
    named.map(async (name) => {
      const why = await tryRepo(gitUrl(s, name));
      return why === undefined ? [] : [tr`Cannot read ${name} with this machine's git login: ${why}`];
    }),
  );
  return {
    good: tr`Connected; ${named.length} ${plural(named.length, 'repository uses', 'repositories use')} this machine's git login`,
    problems: tried.flat(),
  };
}
