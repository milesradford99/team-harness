// Which repositories a token can reach: the setup wizard lists them to choose from, so nobody has to type names.
// Read-only, changes nothing on the platform.

import { tr } from '../lang/index.ts';
import type { Preset } from './presets.ts';

export interface RepoInfo {
  /** `owner/repo`; GitLab may have several levels of groups. */
  name: string;
  isPrivate: boolean;
  canPush: boolean;
}

export interface Reachable {
  /** Which account the token belongs to. */
  login: string;
  repos: RepoInfo[];
  /**
   * Chosen one by one by an admin on the platform, so preselected when choosing repositories; missing for platforms
   * without this.
   */
  chosen?: string[];
}

const TIMEOUT_MS = 20_000;
const PAGE = 100;
const MAX_PAGES = 5;
/** A developer in GitLab: can push ordinary branches. */
const DEVELOPER = 30;

type Json = Record<string, unknown>;
interface Platform {
  api: (host: string) => string;
  list: string;
  headers: (token: string) => Record<string, string>;
  login: string;
  repo: (r: Json) => RepoInfo;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}`, accept: 'application/json' });
const fullName = (r: Json): RepoInfo => ({
  name: String(r.full_name),
  isPrivate: r.private === true,
  canPush: (r.permissions as Json | undefined)?.push === true,
});

const PLATFORMS: Record<Preset, Platform> = {
  github: {
    api: (host) => (host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`),
    list: '/user/repos?sort=pushed',
    headers: bearer,
    login: 'login',
    repo: fullName,
  },
  gitlab: {
    api: (host) => `https://${host}/api/v4`,
    list: '/projects?membership=true&order_by=last_activity_at',
    headers: (token) => ({ 'private-token': token, accept: 'application/json' }),
    login: 'username',
    repo: (r) => {
      const p = (r.permissions ?? {}) as Record<string, { access_level?: number } | null>;
      const level = Math.max(p.project_access?.access_level ?? 0, p.group_access?.access_level ?? 0);
      return {
        name: String(r.path_with_namespace),
        isPrivate: r.visibility !== 'public',
        canPush: level >= DEVELOPER,
      };
    },
  },
  gitee: {
    api: (host) => `https://${host}/api/v5`,
    list: '/user/repos?sort=pushed',
    headers: bearer,
    login: 'login',
    repo: fullName,
  },
};

const REJECTED = (host: string) => tr`${host} rejected the login: the token is incomplete or has expired.`;

/** The official site of the platform; people fill in self-hosted ones. */
export const SITES: Record<Preset, string> = { github: 'github.com', gitlab: 'gitlab.com', gitee: 'gitee.com' };

/**
 * The day the token expires (2026-12-28); undefined if it never does or the platform did not say. Throws for an
 * unrecognized token.
 */
export async function tokenExpiry(kind: Preset, host: string, token: string): Promise<string | undefined> {
  // Gitee offers no way to look this up.
  if (kind === 'gitee') return undefined;
  const p = PLATFORMS[kind];
  const url = `${p.api(host)}${kind === 'gitlab' ? '/personal_access_tokens/self' : '/user'}`;
  const r = await fetch(url, { headers: p.headers(token), signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(
    () => undefined,
  );
  if (r?.status === 401) throw new Error(REJECTED(host));
  if (!r?.ok) return undefined;
  const at =
    kind === 'gitlab'
      ? ((await r.json().catch(() => ({}))) as Json).expires_at
      : r.headers.get('github-authentication-token-expiration');
  return /^\d{4}-\d{2}-\d{2}/.exec(String(at))?.[0];
}

export async function reachableRepos(kind: Preset, host: string, token: string): Promise<Reachable> {
  const p = PLATFORMS[kind];
  const get = async (path: string): Promise<unknown> => {
    const url = `${p.api(host)}${path}`;
    const r = await fetch(url, { headers: p.headers(token), signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(
      (e: Error & { cause?: Error }) => {
        throw new Error(tr`Cannot connect to ${host}: ${e.cause?.message || e.message}`);
      },
    );
    if (r.status === 401) throw new Error(REJECTED(host));
    if (r.status === 403)
      throw new Error(tr`The token lacks permissions on ${host}; create it again following the instructions.`);
    if (!r.ok) throw new Error(tr`${host} returned ${r.status}`);
    return r.json();
  };
  const me = (await get('/user')) as Json;
  const repos: RepoInfo[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const got = (await get(`${p.list}&per_page=${PAGE}&page=${page}`)) as Json[];
    repos.push(...got.map(p.repo));
    if (got.length < PAGE) break;
  }
  return { login: String(me[p.login] ?? ''), repos };
}
