// GitHub App tokens issued per request (D-54, D-60): each covers only that repository and only read or write; no
// permission, no token; the GraphQL token matches this turn's permissions exactly.
// GitHub is mocked after the official docs; the real one is in test/real/github.real.ts.
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { Authorizer, EgressVerdict } from '../contracts/index.ts';
import { createGitHubApp } from './github-app.ts';
import { createGateway, createSystems, Issuers, presetSystem } from './index.ts';

const pair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
const first = pair();
const second = pair();
const API = 'https://api.github.com';
const ALL = ['acme/order', 'acme/web', 'acme/pay', 'other/lib'];

interface Asked {
  repositories?: string[];
  permissions: Record<string, string>;
}

let github: { publicKey: string; granted: Record<string, string>; signed: Asked[]; calls: string[]; lifeMs: number };
let pem: string | undefined;
let can: { read: string[]; write: string[] };

/**
 * Mock GitHub: checks the signature and answers by where the app is installed (one in acme, one in other) and what it
 * was granted.
 */
function answer(url: string, init: RequestInit): [number, unknown] {
  const path = url.slice(API.length);
  github.calls.push(path);
  const auth = String((init.headers as Record<string, string>).authorization).slice('Bearer '.length);
  if (path.startsWith('/installation/repositories')) {
    const id = /^tok-(\d)/.exec(auth)?.[1];
    const mine = ALL.filter((r) => r.startsWith(id === '1' ? 'acme/' : 'other/'));
    return [200, { repositories: mine.map((full_name) => ({ full_name })) }];
  }
  const [head, body, sig] = auth.split('.') as [string, string, string];
  const ok = createVerify('RSA-SHA256').update(`${head}.${body}`).verify(github.publicKey, sig, 'base64url');
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as { iss: string; iat: number; exp: number };
  if (!ok || claims.iss !== '42' || claims.exp - claims.iat > 600) return [401, { message: 'A JSON web token…' }];
  const how = (id: number) => (id === 1 ? 'selected' : 'all');
  const install = (id: number) => ({ id, permissions: github.granted, repository_selection: how(id) });
  if (path.startsWith('/app/installations?')) return [200, [install(1), install(2)]];
  const repo = /^\/repos\/(.+)\/installation$/.exec(path)?.[1];
  if (repo) return ALL.includes(repo) ? [200, install(repo.startsWith('acme/') ? 1 : 2)] : [404, {}];
  const id = /^\/app\/installations\/(\d)\/access_tokens$/.exec(path)?.[1];
  const asked = JSON.parse(String(init.body)) as Asked;
  const more = Object.entries(asked.permissions).some(
    ([k, v]) => !github.granted[k] || (v === 'write' && github.granted[k] !== 'write'),
  );
  if (more) return [422, { message: 'The permissions requested are not granted to this installation.' }];
  github.signed.push(asked);
  return [
    201,
    { token: `tok-${id}-${github.signed.length}`, expires_at: new Date(Date.now() + github.lifeMs).toISOString() },
  ];
}

beforeEach(() => {
  const granted = { metadata: 'read', contents: 'write', pull_requests: 'write', issues: 'write', checks: 'read' };
  github = { publicKey: first.publicKey, granted, signed: [], calls: [], lifeMs: 3600_000 };
  pem = first.privateKey;
  can = { read: ['acme/order', 'acme/web'], write: ['acme/order'] };
  mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const [status, body] = answer(url, init);
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => mock.restoreAll());

function gateway() {
  const db = new DatabaseSync(':memory:');
  const systems = createSystems(db);
  systems.connect(presetSystem('github', { resources: ['acme/*', 'other/*'], appId: '42' }), 'test');
  const grounds: Authorizer['grounds'] = (req, ref, access) =>
    can[access].includes(ref.name) && !(req.readOnly && access === 'write') ? { by: 't:admin' } : undefined;
  const authorizer: Authorizer = {
    registered: () => true,
    grounds,
    authorize: (req) =>
      req.need.kind === 'web' || grounds(req, req.need.ref, req.need.access)
        ? { decision: 'allow' }
        : { decision: 'deny', reason: '没有权限' },
  };
  const gw = createGateway({ db, systems, authorizer, issuers: new Issuers(() => pem) });
  const commander = { channel: 't', id: 'a', name: 'A' };
  return (method: string, url: string, readOnly = false): Promise<EgressVerdict> =>
    gw.decide({
      sessionKey: 's',
      turnId: 1,
      commander,
      readOnly,
      method,
      url,
      headers: { 'x-http-method-override': 'x' },
    });
}

const token = (v: EgressVerdict) => (v.action === 'allow' ? v.setHeaders?.[0]?.[1] : v.reason) ?? '不带钥匙';

describe('tokens issued per request', () => {
  it('covers only that repository; read tokens only read, write tokens write; never asks for permissions the app does not have', async () => {
    const send = gateway();
    assert.equal(token(await send('GET', `${API}/repos/acme/web/pulls`)), 'Bearer tok-1-1');
    assert.deepEqual(github.signed[0], {
      repositories: ['web'],
      permissions: { metadata: 'read', contents: 'read', pull_requests: 'read', issues: 'read', checks: 'read' },
    });
    const push = await send('POST', 'https://github.com/acme/order.git/git-receive-pack');
    assert.equal(token(push), `Basic ${Buffer.from('x-access-token:tok-1-2').toString('base64')}`);
    assert.deepEqual(github.signed[1], {
      repositories: ['order'],
      permissions: { metadata: 'read', contents: 'write', pull_requests: 'write', issues: 'write', checks: 'read' },
    });
  });

  it('endpoints under a repository need not be listed one by one: the token covers only that repository, and the method decides read or write; when the repository is unclear, there is still no credential (INV-02)', async () => {
    const send = gateway();
    for (const [method, path] of [
      ['GET', '/actions/workflows'],
      ['GET', '/check-runs/1/annotations?per_page=5'],
      ['GET', '/pulls?state=open&state=closed'],
    ] as const) {
      assert.match(token(await send(method, `${API}/repos/acme/web${path}`)), /^Bearer /, path);
    }
    assert.ok(
      github.signed.every((s) => s.repositories?.join() === 'web' && !Object.values(s.permissions).includes('write')),
    );
    assert.match(token(await send('POST', `${API}/repos/acme/order/pulls/1/reviews`)), /^Bearer /);
    assert.deepEqual(github.signed.at(-1)?.repositories, ['order']);
    assert.match(
      token(await send('POST', `${API}/repos/acme/web/pulls/1/reviews`)),
      /没有权限/,
      'writes still need write permission',
    );
    for (const path of [
      '/user/repos',
      '/repos/acme/web/%2e%2e/pay/pulls',
      '/repos/acme/web/..%2Fpay',
      '/repos/acme/web//pulls',
    ]) {
      assert.doesNotMatch(token(await send('GET', `${API}${path}`)), /Bearer/, path);
    }
  });

  it('a request without permission is refused, and no token is issued', async () => {
    const send = gateway();
    assert.match(token(await send('POST', `${API}/repos/acme/web/pulls`)), /没有权限/);
    assert.match(token(await send('GET', `${API}/repos/acme/pay/pulls`)), /没有权限/);
    assert.deepEqual(github.calls, []);
  });

  it('a token is reused until it is about to expire; after the private key changes, none of the old ones are used', async () => {
    const send = gateway();
    const get = async () => token(await send('GET', `${API}/repos/acme/web/pulls`));
    assert.deepEqual(await Promise.all([get(), get()]), ['Bearer tok-1-1', 'Bearer tok-1-1']);
    github.publicKey = second.publicKey;
    pem = second.privateKey;
    github.lifeMs = 60_000;
    assert.equal(await get(), 'Bearer tok-1-2');
    assert.equal(await get(), 'Bearer tok-1-3');
  });

  it('which repositories it is installed on, and which were picked one by one: an installation for the whole account does not count', async () => {
    const app = createGitHubApp({ api: API, id: '42', privateKey: () => pem });
    assert.deepEqual(await app.repositories?.(), ALL);
    assert.deepEqual(
      await app.chosen?.(),
      ALL.filter((r) => r.startsWith('acme/')),
    );
    assert.equal(github.calls.filter((c) => c.startsWith('/app/installations?')).length, 1, 'asks only once');
  });

  it('when a token cannot be issued, the request is refused with the reason, and the next one tries again', async () => {
    const send = gateway();
    pem = undefined;
    assert.match(token(await send('GET', `${API}/repos/acme/web/pulls`)), /key set github-app/);
    pem = second.privateKey;
    assert.match(token(await send('GET', `${API}/repos/acme/web/pulls`)), /App ID 或私钥无效/);
    can.read.push('acme/gone');
    pem = first.privateKey;
    assert.match(token(await send('GET', `${API}/repos/acme/gone/pulls`)), /App 未安装到 acme\/gone/);
    assert.equal(token(await send('GET', `${API}/repos/acme/web/pulls`)), 'Bearer tok-1-1');
  });
});

describe("the GraphQL token matches this turn's permissions exactly (INV-03, INV-04)", () => {
  const ask = (readOnly = false) => gateway()('POST', `${API}/graphql`, readOnly);

  it('with writable repositories: covers only those', async () => {
    assert.match(token(await ask()), /^Bearer tok-1/);
    assert.deepEqual(github.signed.at(-1)?.repositories, ['order']);
    assert.equal(github.signed.at(-1)?.permissions.contents, 'write');
  });

  it('with none, or in a read-only turn: read-only, covering only what this group can read, without sensitive repositories it cannot', async () => {
    await ask(true);
    assert.deepEqual(github.signed.at(-1)?.repositories, ['order', 'web']);
    can.write = [];
    await ask();
    assert.deepEqual(github.signed.at(-1)?.repositories, ['order', 'web']);
    assert.ok(!Object.values(github.signed.at(-1)?.permissions ?? {}).includes('write'));
  });

  it('nothing readable, several organizations, or not a POST: refused', async () => {
    can.read = ['acme/order', 'other/lib'];
    can.write = [];
    assert.match(token(await ask()), /分属多个组织/);
    can.read = [];
    assert.match(token(await ask()), /没有可读的仓库/);
    assert.equal(token(await gateway()('GET', `${API}/graphql?query=x`)), '不带钥匙');
  });

  it('a platform with only a fixed credential cannot allow this', () => {
    assert.throws(() => presetSystem('gitlab', { resources: ['a/*'], appId: '1' }), /仅适用于 GitHub/);
  });
});
