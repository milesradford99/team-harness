// The endpoints of the mock code platform used only during setup: which repositories a token reaches, creating a GitHub
// App from a manifest, where the app is installed, and issuing short-lived tokens.
// The half for reading and writing code is in mock-forge.ts. The short-lived token issued here is the one it accepts.
import { generateKeyPairSync } from 'node:crypto';

export interface SetupRequest {
  method: string;
  path: string;
  auth: string;
}

export class MockForgeSetup {
  /** The one-time code given when the manifest is submitted; gone after one use. */
  code: string | undefined;
  /** The repositories the app is installed on, picked on GitHub's page. */
  readonly installed: string[] = [];
  /** The repositories the token reaches. */
  readonly reachable: string[] = [];
  /** When the token expires; left out when it never does. */
  expires: string | undefined;
  readonly #token: string;
  readonly #url: () => string;

  constructor(url: () => string, token: string) {
    this.#url = url;
    this.#token = token;
  }

  /**
   * Returns undefined for what it does not handle. The app's own signature (JWT) is only checked for presence, not
   * verified.
   */
  answer({ method, path, auth }: SetupRequest): { status: number; body: unknown } | undefined {
    const ok = (body: unknown, status = 200) => ({ status, body });
    const claim = /^\/api\/v3\/app-manifests\/([^/]+)\/conversions$/.exec(path)?.[1];
    if (claim) {
      if (method !== 'POST' || claim !== this.code) return ok({ message: 'Not Found' }, 404);
      this.code = undefined;
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const pem = String(privateKey.export({ type: 'pkcs1', format: 'pem' }));
      return ok({ id: 4242, pem, html_url: `${this.#url()}/github-apps/team-brain` }, 201);
    }
    const jwt = /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth);
    const permissions = { metadata: 'read', contents: 'write', pull_requests: 'write', issues: 'write' };
    if (jwt && path === '/api/v3/app/installations')
      return ok(this.installed.length ? [{ id: 7, permissions, repository_selection: 'selected' }] : []);
    if (jwt && /^\/api\/v3\/repos\/.+\/installation$/.test(path)) {
      const repo = path.slice('/api/v3/repos/'.length, -'/installation'.length);
      return this.installed.includes(repo) ? ok({ id: 7, permissions }) : ok({ message: 'Not Found' }, 404);
    }
    if (jwt && path.endsWith('/access_tokens')) {
      return ok({ token: this.#token, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    }
    const known = auth.endsWith(this.#token);
    if (known && path === '/api/v3/installation/repositories') {
      return ok({ repositories: this.installed.map((full_name) => ({ full_name })) });
    }
    if (known && /^\/api\/v[34]\/user$/.test(path)) return ok({ login: 'th-bot', username: 'th-bot' });
    if (known && path === '/api/v3/user/repos') {
      return ok(this.reachable.map((full_name) => ({ full_name, private: true, permissions: { push: true } })));
    }
    if (known && path === '/api/v4/projects') {
      const access = { project_access: { access_level: 30 } };
      return ok(this.reachable.map((path_with_namespace) => ({ path_with_namespace, permissions: access })));
    }
    return undefined;
  }
}
