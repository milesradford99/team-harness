// Small credentials issued each time by a GitHub App (the same for GitHub and GitHub Enterprise Server): each covers
// only a few named repositories, for reading or writing, and expires after an hour.
// API: https://docs.github.com/en/rest/apps/apps . The private key is only used here for signing and never given to
// anyone.
import { createHash, createSign } from 'node:crypto';
import { tr } from '../lang/index.ts';
import { Kept } from './kept.ts';

/** How much permission is wanted. push only pushes code, for the service's own writes to the Harness repository. */
type Scope = 'read' | 'write' | 'push';

export interface TokenIssuer {
  /**
   * Issues a credential, limited to these resources if the platform can do that (on GitHub `owner/repo`, all with the
   * same owner). Throws with the reason if it cannot.
   */
  token(repos: string[], scope: Scope): Promise<string>;
  /**
   * All repositories it covers on this platform; missing if the platform has no such notion, in which case GraphQL
   * cannot be used.
   */
  repositories?(): Promise<string[]>;
  /** Those chosen one by one by an admin on the platform; not counting installations on a whole account. */
  chosen?(): Promise<string[]>;
}

export interface GitHubAppOptions {
  /** The API address, such as https://api.github.com or https://git.corp/api/v3. */
  api: string;
  id: string;
  /** The private key (PEM), fetched every time. */
  privateKey: () => string | undefined;
}

type Json = Record<string, unknown>;
interface Installation {
  id: number;
  permissions: Record<string, string>;
}

/** One installation on an account: on all repositories, or only on the chosen ones. */
interface Placed extends Installation {
  repository_selection?: 'all' | 'selected';
  suspended_at?: string | null;
}

const TIMEOUT_MS = 15_000;
/** Replace a credential with less than this left: pushing a large repository with git takes a while. */
const RENEW_MS = 10 * 60_000;
/** How long before asking again where the app is installed and which repositories it covers. */
const FRESH_MS = 5 * 60_000;
const MAX_PAGES = 10;
/** A credential can list at most 500 repositories, GitHub's limit. */
const MAX_REPOS = 500;

/**
 * Which permissions are wanted, and up to which level for writing. Leaves out those the app itself lacks (GitHub would
 * refuse the whole request).
 * workflows is not recommended for the app by default; with it, people who can write the repository can change CI
 * settings. An automatically created app gets actions read-only; an admin has to change it to write before checks can
 * be run again.
 */
const WANTED: Record<string, 'read' | 'write'> = {
  metadata: 'read',
  contents: 'write',
  pull_requests: 'write',
  issues: 'write',
  workflows: 'write',
  actions: 'write',
  checks: 'read',
  statuses: 'read',
};

function permissions(scope: Scope, granted: Record<string, string>): Record<string, string> {
  const names = scope === 'push' ? ['metadata', 'contents'] : Object.keys(WANTED);
  return Object.fromEntries(
    names.flatMap((n) => {
      if (!granted[n]) return [];
      const level = scope !== 'read' && WANTED[n] === 'write' && granted[n] !== 'read' ? 'write' : 'read';
      // workflows only has the write level.
      return n === 'workflows' && level === 'read' ? [] : [[n, level]];
    }),
  );
}

function signature(id: string, pem: string): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  // One minute earlier: the two clocks may differ a little.
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: id })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(pem, 'base64url')}`;
}

const caller =
  (api: string) =>
  async (path: string, auth: string, body?: object): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${api}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${auth}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((e: Error & { cause?: Error }) => {
      throw new Error(tr`Cannot connect to ${api}: ${e.cause?.message || e.message}`);
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };

export function createGitHubApp(o: GitHubAppOptions): TokenIssuer {
  const tokens = new Kept<string>();
  const installs = new Kept<Installation>();
  const lists = new Kept<{ all: string[]; chosen: string[] }>();
  let signedWith = '';

  /**
   * A short-lived signature proving "I am this app". After the private key changes, those signed earlier are no longer
   * used.
   */
  const jwt = () => {
    const pem = o.privateKey();
    if (!pem) throw new Error(tr`The private key of the GitHub App is not set`);
    const mark = createHash('sha256').update(pem).digest('hex');
    if (mark !== signedWith) for (const k of [tokens, installs, lists]) k.clear();
    signedWith = mark;
    return signature(o.id, pem);
  };

  const call = caller(o.api);

  const good = (r: { status: number; body: Json }, what: string): Json => {
    if (r.status < 300) return r.body;
    const hint = r.status === 401 ? tr`: the App ID or the private key is invalid` : '';
    throw new Error(
      tr`GitHub returned ${r.status} when ${what}${hint} (${String(r.body.message ?? tr`no explanation`)})`,
    );
  };

  const installation = (repo: string) =>
    installs.get(repo, async () => {
      const r = await call(`/repos/${repo}/installation`, jwt());
      if (r.status === 404)
        throw new Error(tr`The GitHub App is not installed on ${repo}, or the repository does not exist`);
      return {
        value: good(r, tr`looking up the installation on ${repo}`) as unknown as Installation,
        until: Date.now() + FRESH_MS,
      };
    });

  const sign = async (i: Installation, scope: Scope, repos?: string[]) => {
    const body = { permissions: permissions(scope, i.permissions), ...(repos ? { repositories: repos } : {}) };
    const r = good(await call(`/app/installations/${i.id}/access_tokens`, jwt(), body), tr`issuing a token`);
    return { value: String(r.token), until: Date.parse(String(r.expires_at)) - RENEW_MS };
  };

  const listOf = async (i: Installation): Promise<string[]> => {
    const { value: token } = await sign({ ...i, permissions: { metadata: 'read' } }, 'read');
    const out: string[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = good(
        await call(`/installation/repositories?per_page=100&page=${page}`, token),
        tr`listing repositories`,
      );
      const got = (r.repositories as { full_name: string }[]).map((x) => x.full_name.toLowerCase());
      out.push(...got);
      if (got.length < 100) break;
    }
    return out;
  };

  /** All repositories the app is installed on, and those chosen one by one. */
  const placed = () => {
    jwt();
    return lists.get('all', async () => {
      const r = await call('/app/installations?per_page=100', jwt());
      const all = (good(r, tr`looking up where the app is installed`) as unknown as Placed[]).filter(
        (i) => !i.suspended_at,
      );
      const names = await Promise.all(all.map(listOf));
      const chosen = names.filter((_, n) => all[n]?.repository_selection === 'selected');
      return { value: { all: names.flat(), chosen: chosen.flat() }, until: Date.now() + FRESH_MS };
    });
  };

  return {
    async token(repos, scope) {
      if (repos.length > MAX_REPOS)
        throw new Error(tr`A single token supports at most ${MAX_REPOS} repositories, and there are ${repos.length}`);
      // First check whether the private key changed: if so, nothing remembered can be used any more.
      jwt();
      const sorted = [...repos].sort();
      return tokens.get(`${scope} ${sorted.join(' ')}`, async () => {
        const i = await installation(sorted[0] as string);
        return sign(
          i,
          scope,
          sorted.map((r) => r.split('/')[1] as string),
        );
      });
    },
    repositories: async () => (await placed()).all,
    chosen: async () => (await placed()).chosen,
  };
}
