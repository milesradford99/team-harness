// A mock MCP service that needs sign-in authorization (D-97): the same address is both the MCP service and its
// authorization server.
// Follows the specification and is as strict as Notion: a refresh token changes after use, and reusing an old one
// revokes the whole authorization (so two sides renewing at once are caught).
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

interface Grant {
  who: string;
  client: string;
  access: string[];
  refresh: string | undefined;
  used: string[];
  dead?: string;
}

const random = (kind: string) => `${kind}_${randomBytes(18).toString('hex')}`;
const TOOLS = ['notion-search', 'notion-fetch', 'notion-get-self', 'notion-create-pages', 'notion-delete-pages'];

export class MockNotion {
  readonly caFile: string;
  readonly #cert: { key: Buffer; cert: Buffer };
  readonly #server: Server;
  readonly #host: string;
  readonly #clients = new Map<string, string>();
  readonly #codes = new Map<string, { q: URLSearchParams; who: string }>();
  readonly grants: Grant[] = [];
  /** Requests received, as `method path`. */
  readonly asked: string[] = [];
  /** How many seconds an access token lasts. */
  ttl = 3600;
  /** Changes some of the public information, to try what happens when the other side is wrong. */
  meta: Record<string, unknown> = {};
  /** The authorization server is broken, which says nothing about whether this authorization still counts. */
  down = false;
  /** Token exchanges wait for this first, to try cancelling halfway. */
  hold: Promise<void> | undefined;
  /** Accepts no access token from now on until it is renewed. */
  readonly #refused = new Set<string>();
  port = 0;

  constructor(dir: string, host = '127.0.0.1') {
    this.#host = host;
    this.caFile = join(dir, 'mock-ca.crt');
    const key = join(dir, 'mock-ca.key');
    const names = `subjectAltName=IP:127.0.0.1,DNS:${host === '127.0.0.1' ? 'localhost' : host}`;
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', this.caFile];
    execFileSync('openssl', [...args, '-subj', '/CN=mock', '-addext', names], { stdio: 'ignore' });
    this.#cert = { key: readFileSync(key), cert: readFileSync(this.caFile) };
    this.#server = createServer(this.#cert, (req, res) => void this.#answer(req, res));
  }

  async start(port = 0) {
    await new Promise<void>((done) => this.#server.listen(port, '127.0.0.1', done));
    this.port = (this.#server.address() as AddressInfo).port;
  }
  stop = () => {
    this.#server.closeAllConnections();
    this.#server.close();
  };

  get address(): string {
    return `${this.#host}:${this.port}`;
  }
  get base(): string {
    return this.port === 443 ? `https://${this.#host}` : `https://${this.address}`;
  }

  /** Every token issued: used to search places where none should appear. */
  get refreshTokens(): string[] {
    return this.grants.flatMap((g) => [...g.used, ...(g.refresh ? [g.refresh] : [])]);
  }
  get accessTokens(): string[] {
    return this.grants.flatMap((g) => g.access);
  }

  /** An admin signs in and agrees on the other side's page; returns the address to go back to. */
  approve(url: string, who = '团队机器人'): URL {
    const q = new URL(url).searchParams;
    const back = new URL(q.get('redirect_uri') ?? '');
    const ok =
      url.startsWith(`${this.base}/authorize?`) &&
      this.#clients.get(q.get('client_id') ?? '') === back.href &&
      q.get('code_challenge_method') === 'S256' &&
      q.get('resource') === `${this.base}/mcp`;
    if (!ok) throw new Error(`wrong sign-in address: ${url}`);
    const code = random('code');
    this.#codes.set(code, { q, who });
    back.search = new URLSearchParams({ code, state: q.get('state') ?? '', iss: this.base }).toString();
    return back;
  }

  /** The current access tokens expire early and must be renewed. */
  refuse = () => {
    for (const t of this.accessTokens) this.#refused.add(t);
  };
  /** Revoked on the other side, for example when an admin removed the connection. */
  revoke = () => {
    for (const g of this.grants) g.dead ??= 'revoked';
  };

  #issue(g: Grant) {
    const [access, refresh] = [random('at'), random('rt')];
    g.access.push(access);
    if (g.refresh) g.used.push(g.refresh);
    g.refresh = refresh;
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: this.ttl };
  }

  #token(p: URLSearchParams): object | string {
    if (this.down) return 'temporarily_unavailable';
    if (!this.#clients.has(p.get('client_id') ?? '')) return 'invalid_client';
    if (p.get('resource') !== `${this.base}/mcp`) return 'invalid_target';
    if (p.get('grant_type') === 'authorization_code') {
      const code = this.#codes.get(p.get('code') ?? '');
      this.#codes.delete(p.get('code') ?? '');
      const proof = createHash('sha256')
        .update(p.get('code_verifier') ?? '')
        .digest('base64url');
      const same = (k: string) => code?.q.get(k) === p.get(k);
      if (!code || code.q.get('code_challenge') !== proof || !same('redirect_uri') || !same('client_id'))
        return 'invalid_grant';
      const g: Grant = { who: code.who, client: p.get('client_id') ?? '', access: [], refresh: undefined, used: [] };
      this.grants.push(g);
      return this.#issue(g);
    }
    const old = p.get('refresh_token') ?? '';
    const g = this.grants.find((x) => x.refresh === old || x.used.includes(old));
    if (g?.used.includes(old)) g.dead ??= 'replayed';
    if (!g || g.dead || g.client !== p.get('client_id')) return 'invalid_grant';
    return this.#issue(g);
  }

  #rpc(method: string, params: Record<string, unknown>, g: Grant): object {
    const say = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
    if (method === 'initialize')
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'n', version: '1' },
      };
    if (method === 'tools/list')
      return {
        tools: TOOLS.map((name) => ({
          name,
          description: `${name} 的说明`,
          inputSchema: { type: 'object', properties: { query: { type: 'string', description: '关键字' } } },
        })),
      };
    if (params.name === 'notion-get-self')
      return say({
        workspace: { id: 'w1', name: '示例团队' },
        user: { id: 'u1', name: g.who, email: 'bot@example.com' },
      });
    return say({ by: g.who, name: params.name, got: params.arguments, token: g.access.at(-1) });
  }

  async #answer(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const said = Buffer.concat(chunks).toString();
    const { pathname } = new URL(req.url ?? '/', this.base);
    this.asked.push(`${req.method} ${pathname}`);
    const reply = (status: number, body?: object, headers = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(body && JSON.stringify(body));
    if (pathname === '/.well-known/oauth-protected-resource/mcp')
      return reply(200, { resource: `${this.base}/mcp`, authorization_servers: [this.base] });
    if (pathname === '/.well-known/oauth-authorization-server')
      return reply(200, {
        ...{
          issuer: this.base,
          authorization_endpoint: `${this.base}/authorize`,
          token_endpoint: `${this.base}/token`,
        },
        ...{ registration_endpoint: `${this.base}/register`, revocation_endpoint: `${this.base}/revoke` },
        ...{ response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] },
        ...{ token_endpoint_auth_methods_supported: ['client_secret_basic', 'none'] },
        ...{ authorization_response_iss_parameter_supported: true, ...this.meta },
      });
    if (pathname === '/register') {
      const c = JSON.parse(said) as { redirect_uris: string[]; application_type?: string };
      if (c.application_type !== 'native') return reply(400, { error: 'invalid_redirect_uri' });
      const id = random('client');
      this.#clients.set(id, c.redirect_uris[0] ?? '');
      return reply(201, { ...c, client_id: id });
    }
    if (pathname === '/token') {
      await this.hold;
      const r = this.#token(new URLSearchParams(said));
      return typeof r === 'string' ? reply(this.down ? 503 : 400, { error: r }) : reply(200, r);
    }
    if (pathname === '/revoke') {
      const token = new URLSearchParams(said).get('token');
      for (const g of this.grants) if (g.refresh === token) g.dead ??= 'ended';
      return reply(200, {});
    }
    if (pathname !== '/mcp') return reply(404, {});
    const token = (req.headers.authorization ?? '').replace('Bearer ', '');
    const g = this.grants.find((x) => x.access.includes(token) && !x.dead);
    if (!g || this.#refused.has(token)) {
      const where = `${this.base}/.well-known/oauth-protected-resource/mcp`;
      return reply(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${where}"` });
    }
    if (req.method !== 'POST') return reply(405);
    const m = JSON.parse(said) as { id?: number; method: string; params?: Record<string, unknown> };
    if (m.id === undefined) return reply(202);
    return reply(200, { jsonrpc: '2.0', id: m.id, result: this.#rpc(m.method, m.params ?? {}, g) });
  }
}
