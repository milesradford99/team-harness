// Whether the main branch of the Harness repository is protected (D-12): the service can push branches to it, and
// without protection team rules could be changed without a review.
// Only asks the platform and changes no settings. Knows GitHub and self-hosted GitHub; for other platforms admins have
// to check themselves.

import { tr } from '../lang/index.ts';
import type { Check } from './checks.ts';

export interface RepoAccess {
  url: string;
  token: string | undefined;
}

type Json = Record<string, unknown>;

const TIMEOUT_MS = 15_000;

async function get(url: string, token: string | undefined): Promise<{ status: number; body: unknown }> {
  const r = await fetch(url, {
    headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: r.status, body: await r.json().catch(() => undefined) };
}

/** The kinds of rules in a ruleset that block direct pushes. */
const BLOCKS_PUSH = new Set(['pull_request', 'update']);

export async function checkTrunk({ url, token }: RepoAccess): Promise<Check> {
  const { host, pathname } = new URL(url);
  const repo = pathname.replace(/^\/|\/$|\.git$/g, '');
  const api = `${host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`}/repos/${repo}`;
  const manual = tr`On the code hosting platform, protect the main branch of ${repo}: require a review before merging, and keep the account used by Team Harness from pushing directly`;
  const unknown = (why: string): Check => ({
    level: 'warn',
    text: tr`Cannot check whether the main branch of the Harness repository is protected: ${why}`,
    fix: manual,
  });
  try {
    const info = await get(api, token);
    const branch = (info.body as Json | undefined)?.default_branch;
    if (info.status !== 200 || typeof branch !== 'string') return unknown(tr`${host} returned ${info.status}`);
    const [detail, rules] = await Promise.all([
      get(`${api}/branches/${encodeURIComponent(branch)}`, token),
      get(`${api}/rules/branches/${encodeURIComponent(branch)}`, token),
    ]);
    const list = Array.isArray(rules.body) ? (rules.body as { type?: string }[]) : [];
    const guarded =
      (detail.body as Json | undefined)?.protected === true || list.some((r) => BLOCKS_PUSH.has(r.type ?? ''));
    if (!guarded) {
      const plan =
        rules.status === 403
          ? tr` (not supported by the current GitHub plan; private repositories need Pro or higher)`
          : '';
      return {
        level: 'warn',
        text: tr`The branch ${branch} of the Harness repository is not protected, so team rules could be changed without a review${plan}`,
        fix: manual,
        at: 'harness',
      };
    }
    const admin = ((info.body as Json).permissions as Json | undefined)?.admin === true;
    if (!admin) return { level: 'ok', text: tr`The branch ${branch} of the Harness repository is protected` };
    const text = tr`The branch ${branch} of the Harness repository is protected, but the account in use is an admin of the repository and may bypass the protection`;
    return {
      level: 'warn',
      text,
      fix: tr`Create a token with an account that only has write access, then replace the token of the Harness repository`,
      at: 'harness',
    };
  } catch (e) {
    return unknown((e as Error).message);
  }
}
