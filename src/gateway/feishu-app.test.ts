// Connecting Feishu Docs (D-79): the App Secret is used only to get a token, and the token goes only on requests that
// were let through; deleting, sharing and messaging are not on the list.
// Feishu is mocked: endpoints follow the official docs, and the request for each command follows lark-cli --dry-run.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, it, mock } from 'node:test';
import type { AccessRequest, Authorizer } from '../contracts/index.ts';
import { createGateway, createSystems, feishuSystem, Issuers, probe } from './index.ts';

const API = 'https://open.feishu.cn/open-apis';
let secret: string | undefined;
let expire: number;
let signed: unknown[];

beforeEach(() => {
  [secret, expire, signed] = ['s1', 7200, []];
  mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, `${API}/auth/v3/tenant_access_token/internal`);
    const asked = JSON.parse(String(init.body)) as { app_id: string; app_secret: string };
    signed.push(asked);
    const ok = asked.app_id === 'cli_docs' && /^s\d$/.test(asked.app_secret);
    // Feishu answers 200 even for errors.
    const said = ok
      ? { code: 0, tenant_access_token: `t-${signed.length}`, expire }
      : { code: 10014, msg: 'app secret invalid' };
    return new Response(JSON.stringify(said));
  });
});
afterEach(() => mock.restoreAll());

function gateway(writable = false) {
  const db = new DatabaseSync(':memory:');
  const systems = createSystems(db);
  systems.connect(feishuSystem({ appId: 'cli_docs' }), 'test');
  const asked: AccessRequest[] = [];
  const authorizer: Authorizer = {
    registered: () => true,
    grounds: () => undefined,
    authorize(req) {
      asked.push(req);
      const write = req.need.kind === 'resource' && req.need.access === 'write';
      return write && !writable ? { decision: 'deny', reason: '没有写入权限' } : { decision: 'allow' };
    },
  };
  const gw = createGateway({ db, systems, authorizer, issuers: new Issuers(() => secret) });
  const commander = { channel: 't', id: 'a', name: 'A' };
  const headers = { authorization: 'Bearer placeholder-not-a-secret' };
  const send = async (method: string, path: string) => {
    const v = await gw.decide({ sessionKey: 's', turnId: 1, commander, method, url: `${API}${path}`, headers });
    return v.action === 'allow' ? (v.setHeaders?.[0]?.[1] ?? '不带钥匙') : v.reason;
  };
  return { send, asked };
}

it("reads get the app's token, which is reused; it is replaced when it is about to expire or the App Secret changes", async () => {
  const { send } = gateway();
  assert.equal(await send('POST', '/docs_ai/v1/documents/ABC/fetch'), 'Bearer t-1');
  assert.equal(await send('GET', '/wiki/v2/spaces/node_by_token?token=ABC'), 'Bearer t-1');
  assert.equal(await send('GET', '/base/v3/bases/B/tables/T/records?limit=20&offset=0'), 'Bearer t-1');
  secret = 's2';
  assert.equal(await send('POST', '/search/v2/doc_wiki/search'), 'Bearer t-2');
  const soon = gateway();
  expire = 300;
  secret = 's3';
  assert.equal(await soon.send('POST', '/docs_ai/v1/documents/ABC/fetch'), 'Bearer t-3');
  assert.equal(await soon.send('POST', '/docs_ai/v1/documents/ABC/fetch'), 'Bearer t-4');
});

it('writing needs permission; endpoints off the list never reach Feishu', async () => {
  const { send, asked } = gateway();
  assert.match(await send('PUT', '/docs_ai/v1/documents/ABC'), /没有写入权限/);
  assert.match(await send('POST', '/sheet_ai/v2/spreadsheets/S/tools/invoke_write'), /没有写入权限/);
  assert.equal(asked.length, 2);
  assert.equal(await gateway(true).send('PUT', '/docs_ai/v1/documents/ABC'), 'Bearer t-1');
  for (const [method, path] of [
    ['DELETE', '/drive/v1/files/ABC?type=docx'],
    ['POST', '/drive/v1/permissions/ABC/members?type=docx'],
    ['POST', '/im/v1/messages?receive_id_type=chat_id'],
    ['GET', '/contact/v3/users/ou_1'],
    ['POST', '/auth/v3/tenant_access_token/internal'],
    ['POST', '/docs_ai/v1/documents/..%2F..%2Fim/fetch'],
  ] as const) {
    const said = await send(method, path);
    assert.match(said, /网关拒绝/, `${method} ${path}: ${said}`);
  }
});

it('a wrong or missing App Secret is explained; every attack case run when connecting is blocked', async () => {
  const { send } = gateway();
  secret = 'wrong';
  assert.match(await send('GET', '/wiki/v2/spaces'), /检查 App ID 和 App Secret.*app secret invalid/);
  secret = undefined;
  assert.match(await send('GET', '/wiki/v2/spaces'), /key set feishu-docs/);
  assert.deepEqual(probe(feishuSystem({ appId: 'cli_docs' })), []);
});
