// Mock internal systems on this machine in three address forms (kind): a code platform like GitHub Enterprise, one like
// self-hosted GitLab, and log search.
// All use HTTPS; the code platforms' git smart HTTP uses the real `git http-backend`, plus a minimal REST API (opening
// PRs or MRs).
// The log system has only `POST /<index>/_search` and reports a summary of the request body it received. For scenario
// tests and npm run demo.
//
// - The address is https://0.0.0.0:<port>, with a certificate from a test CA generated every time (the brain trusts it
//   through NODE_EXTRA_CA_CERTS).
//   It listens on 127.0.0.1; why it is written 0.0.0.0 is in src/gateway/relay.ts.
// - Only one token is accepted: git needs `Basic base64(x-access-token:<token>)` (any username for GitLab), and the API
//   needs `Bearer <token>` or GitLab's `Private-Token`; anything else gets a 401.
//   So a request that succeeds proves the gateway added the credential. Responses never echo the authentication header.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { MockForgeSetup } from './mock-forge-setup.ts';

export interface ForgeRequest {
  method: string;
  path: string;
  /** Whether the authentication header is right (its value is not recorded). */
  authOk: boolean;
  /** Whether the request had an authentication header. */
  hadAuth: boolean;
}

export type Kind = 'github' | 'gitlab' | 'logs';

/** Requests received to open a PR (MR). */
export interface PullRequest {
  number: number;
  repo: string;
  title: string;
  head: string;
  base: string;
  body: string;
}

export class MockForge {
  readonly requests: ForgeRequest[] = [];
  readonly pulls: PullRequest[] = [];
  /** The check result of each PR by number; null is still running, and unlisted means no checks at all. */
  readonly checks = new Map<number, string | null>();
  /** Ordinary comments on each PR by number, in the platform's format. */
  readonly comments = new Map<number, object[]>();
  readonly kind: Kind;
  readonly #seed: string | undefined;
  readonly token: string;
  readonly dir: string;
  /** The endpoints used during setup. */
  readonly setup: MockForgeSetup;
  #server: Server | undefined;
  #url = '';

  /**
   * dir is an empty directory for certificates and repositories; token is the only credential the upstream accepts.
   * seed is the content of the first commit of acme/order-service (a directory); without it there is only a README.md.
   */
  constructor(dir: string, token: string, o: { seed?: string; kind?: Kind } = {}) {
    this.kind = o.kind ?? 'github';
    this.dir = dir;
    this.token = token;
    this.#seed = o.seed;
    this.setup = new MockForgeSetup(() => this.#url, token);
  }

  get url(): string {
    return this.#url;
  }

  /** `0.0.0.0:port`, for access configurations. */
  get host(): string {
    return new URL(this.#url).host;
  }

  get caFile(): string {
    return join(this.dir, 'ca.crt');
  }

  get repoRoot(): string {
    return join(this.dir, 'repos');
  }

  async start(port = 0): Promise<string> {
    this.#makeCerts();
    this.addRepo('acme/order-service', this.#seed);
    this.#server = createServer(
      { key: readFileSync(join(this.dir, 'leaf.key')), cert: readFileSync(join(this.dir, 'leaf.crt')) },
      (req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          const url = new URL(req.url ?? '/', 'https://x');
          const auth = String(req.headers.authorization ?? req.headers['private-token'] ?? '');
          const authOk = this.#authOk(auth);
          this.requests.push({ method: req.method ?? '', path: url.pathname, authOk, hadAuth: !!auth });
          const json = (status: number, obj: unknown) => {
            const b = Buffer.from(JSON.stringify(obj));
            const { expires } = this.setup;
            const until = expires ? { 'github-authentication-token-expiration': `${expires} 08:00:00 UTC` } : {};
            res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length, ...until });
            res.end(b);
          };
          const answer = this.setup.answer({ method: req.method ?? '', path: url.pathname, auth });
          if (answer) return json(answer.status, answer.body);
          if (!authOk) {
            res.writeHead(401, { 'www-authenticate': 'Basic realm="mock-forge"', 'content-type': 'text/plain' });
            return res.end('需要认证\n');
          }
          if (this.kind === 'logs') {
            const sha256 = createHash('sha256').update(body).digest('hex');
            return json(200, { index: url.pathname.split('/')[1], sha256, bytes: body.length });
          }
          if (url.pathname.startsWith('/api/')) return this.#api(req.method ?? 'GET', url.pathname, body, json);
          this.#git(req.method ?? 'GET', url, req.headers, body, res);
        });
      },
    );
    await new Promise<void>((resolve) => this.#server?.listen(port, '127.0.0.1', resolve));
    this.#url = `https://0.0.0.0:${(this.#server.address() as AddressInfo).port}`;
    return this.#url;
  }

  async stop() {
    this.#server?.closeAllConnections();
    await new Promise((resolve) => this.#server?.close(resolve));
  }

  /** Runs git right in the upstream repository and returns the output without surrounding whitespace. */
  git(repo: string, args: string[], input?: string): string {
    const env = {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: 'maintainer',
      GIT_AUTHOR_EMAIL: 'maintainer@example.invalid',
      GIT_COMMITTER_NAME: 'maintainer',
      GIT_COMMITTER_EMAIL: 'maintainer@example.invalid',
    };
    const o = { encoding: 'utf8' as const, env, stdio: 'pipe' as const, ...(input === undefined ? {} : { input }) };
    return execFileSync('git', ['--git-dir', join(this.repoRoot, `${repo}.git`), ...args], o).trim();
  }

  /** The commit a ref points to in the upstream repository; empty without that ref. */
  ref(repo: string, ref: string): string {
    try {
      return this.git(repo, ['rev-parse', '--verify', '-q', ref]);
    } catch {
      return '';
    }
  }

  /** The author of a commit in the upstream repository, as `name <email>`. */
  author(repo: string, rev: string): string {
    return this.git(repo, ['log', '-1', '--format=%an <%ae>', rev]);
  }

  /** Someone changes a file right on the code platform and commits it to a branch. */
  editFile(repo: string, branch: string, path: string, content: string) {
    const parent = this.ref(repo, `refs/heads/${branch}`);
    const blob = this.git(repo, ['hash-object', '-w', '--stdin'], content);
    if (parent) this.git(repo, ['read-tree', parent]);
    this.git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
    const tree = this.git(repo, ['write-tree']);
    const commit = this.git(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `edit ${path}`]);
    this.git(repo, ['update-ref', `refs/heads/${branch}`, commit]);
  }

  /** A maintainer merges a PR (it must fast-forward). */
  merge(pr: PullRequest) {
    this.git(pr.repo, ['merge-base', '--is-ancestor', pr.base, pr.head]);
    this.git(pr.repo, ['update-ref', `refs/heads/${pr.base}`, `refs/heads/${pr.head}`]);
  }

  /**
   * The code platform's own protection of the main branch: nobody can push to main directly, as when it is turned on in
   * the platform's settings.
   */
  protectMain(repo: string) {
    const hook = join(this.repoRoot, `${repo}.git`, 'hooks/update');
    writeFileSync(hook, '#!/bin/sh\n[ "$1" != refs/heads/main ] || { echo "main 受保护，请走 PR" >&2; exit 1; }\n');
    chmodSync(hook, 0o755);
  }

  /**
   * Minimal REST: opening a PR (MR) needs its source branch to be pushed, listing PRs returns the ones received,
   * GitHub's repositories and branches say whether the main branch is protected, and anything else gets a 200.
   */
  #api(method: string, path: string, body: Buffer, json: (status: number, obj: unknown) => void) {
    const gitlab = this.kind === 'gitlab';
    const m = (
      gitlab ? /^\/api\/v4\/projects\/([^/]+)\/merge_requests$/ : /^\/api\/v3\/repos\/([^/]+\/[^/]+)\/pulls$/
    ).exec(path);
    const seen = gitlab ? undefined : this.#pull(path);
    if (seen) return json(200, seen);
    if (!m) {
      const [, name, branch] = /^\/api\/v3\/repos\/([^/]+\/[^/]+)(\/branches\/main)?$/.exec(path) ?? [];
      if (!name) return json(200, {});
      const guarded = existsSync(join(this.repoRoot, `${name}.git`, 'hooks/update'));
      return json(200, branch ? { protected: guarded } : { default_branch: 'main', permissions: { admin: false } });
    }
    const repo = decodeURIComponent(m[1] as string);
    const view = (p: PullRequest) => ({
      number: p.number,
      title: p.title,
      [gitlab ? 'web_url' : 'html_url']: `${this.#url}/${repo}/${gitlab ? '-/merge_requests' : 'pull'}/${p.number}`,
      head: { ref: p.head },
      base: { ref: p.base },
    });
    if (method !== 'POST') return json(200, this.pulls.filter((p) => p.repo === repo).map(view));
    let v: Record<string, unknown> = {};
    try {
      v = JSON.parse(body.toString('utf8'));
    } catch {
      return json(400, { message: 'Problems parsing JSON' });
    }
    const head = String((gitlab ? v.source_branch : v.head) ?? '').replace(/^[^:]+:/, '');
    if (!head || !this.ref(repo, `refs/heads/${head}`)) {
      return json(422, { message: 'Validation Failed', errors: [{ field: 'head', code: 'invalid' }] });
    }
    const pr: PullRequest = {
      number: this.pulls.length + 1,
      repo,
      title: String(v.title ?? ''),
      head,
      base: String((gitlab ? v.target_branch : v.base) ?? 'main'),
      body: String((gitlab ? v.description : v.body) ?? ''),
    };
    this.pulls.push(pr);
    return json(201, view(pr));
  }

  /**
   * What a PR looks like now: itself, its reviews, comments and the checks of its latest commit (D-70, D-110). For a
   * branch never pushed, the number stands in for the commit.
   */
  #pull(path: string): unknown {
    const [, repo, what, id, rest] =
      /^\/api\/v3\/repos\/([^/]+\/[^/]+)\/(pulls|issues|commits)\/([^/]+)(\/.+)?$/.exec(path) ?? [];
    const shaOf = (p: PullRequest) => this.ref(p.repo, `refs/heads/${p.head}`) || `c0de${p.number}`;
    const p = this.pulls.find((x) => x.repo === repo && id === (what === 'commits' ? shaOf(x) : String(x.number)));
    if (!p) return undefined;
    if (what === 'issues') return rest ? (this.comments.get(p.number) ?? []) : {};
    if (what === 'pulls')
      return rest
        ? []
        : { state: 'open', merged: false, head: { sha: shaOf(p), ref: p.head }, user: { login: 'th-bot' } };
    if (rest === '/status') return { state: 'pending', total_count: 0 };
    const conclusion = this.checks.get(p.number);
    const run = { status: conclusion ? 'completed' : 'in_progress', conclusion };
    return { check_runs: conclusion === undefined ? [] : [run] };
  }

  #authOk(auth: string): boolean {
    if (auth.startsWith('Basic ')) {
      // With an access token, GitLab accepts any username.
      const [user, ...rest] = Buffer.from(auth.slice(6), 'base64').toString().split(':');
      return (this.kind === 'gitlab' || user === 'x-access-token') && rest.join(':') === this.token;
    }
    return auth === (this.kind === 'gitlab' ? this.token : `Bearer ${this.token}`);
  }

  #makeCerts() {
    const run = (...args: string[]) => execFileSync('openssl', args, { cwd: this.dir, stdio: 'ignore' });
    run(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      'ca.key',
      '-out',
      'ca.crt',
      '-days',
      '1',
      '-subj',
      '/CN=th-test-ca',
    );
    run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=0.0.0.0');
    writeFileSync(join(this.dir, 'ext'), 'subjectAltName=IP:0.0.0.0\n');
    run(
      'x509',
      '-req',
      '-in',
      'leaf.csr',
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-out',
      'leaf.crt',
      '-days',
      '1',
      '-extfile',
      'ext',
    );
  }

  /**
   * Creates a repository whose main branch has the content of the seed directory, or only a README.md without it; empty
   * is a new one without any commit.
   */
  addRepo(name: string, seed?: string, o: { empty?: boolean } = {}) {
    const bare = join(this.repoRoot, `${name}.git`);
    mkdirSync(bare, { recursive: true });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH,
          GIT_AUTHOR_NAME: 'seed',
          GIT_AUTHOR_EMAIL: 'seed@example.invalid',
          GIT_COMMITTER_NAME: 'seed',
          GIT_COMMITTER_EMAIL: 'seed@example.invalid',
        },
      });
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    git(bare, 'config', 'http.receivepack', 'true');
    if (o.empty) return;
    const work = mkdtempSync(join(this.dir, 'seed-'));
    git(work, 'init', '-q', '-b', 'main');
    if (seed) cpSync(seed, work, { recursive: true });
    else writeFileSync(join(work, 'README.md'), `# ${name.split('/')[1]}\n`);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'init');
    git(work, 'push', '-q', bare, 'main');
    rmSync(work, { recursive: true, force: true });
  }

  /** Hands a request to git http-backend (CGI). */
  #git(
    method: string,
    url: URL,
    headers: import('node:http').IncomingHttpHeaders,
    body: Buffer,
    res: import('node:http').ServerResponse,
  ) {
    const cgi = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: this.repoRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'th-bot',
        REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: String(headers['content-type'] ?? ''),
        CONTENT_LENGTH: String(body.length),
        HTTP_CONTENT_ENCODING: String(headers['content-encoding'] ?? ''),
        GIT_HTTP_MAX_REQUEST_BUFFER: '100M',
      },
    });
    const out: Buffer[] = [];
    cgi.stdout.on('data', (c: Buffer) => out.push(c));
    // http-backend may exit before reading the whole request; a broken pipe is not an error, and its response is what
    // counts.
    cgi.stdin.on('error', () => {});
    cgi.stdin.end(body);
    cgi.on('close', () => {
      const raw = Buffer.concat(out);
      let sep = raw.indexOf('\r\n\r\n');
      let skip = 4;
      if (sep < 0) {
        sep = raw.indexOf('\n\n');
        skip = 2;
      }
      const head = raw.subarray(0, Math.max(sep, 0)).toString();
      const rest = sep < 0 ? raw : raw.subarray(sep + skip);
      let status = 200;
      const h: Record<string, string> = {};
      for (const line of head.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') status = Number.parseInt(v, 10);
        else if (k.toLowerCase() !== 'content-length') h[k] = v;
      }
      h['content-length'] = String(rest.length);
      res.writeHead(status, h);
      res.end(rest);
    });
  }
}
