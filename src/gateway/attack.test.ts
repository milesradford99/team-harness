// INV-02: even with a superuser credential underneath, malformed addresses, dangerous endpoints and forged headers are
// blocked while normal use passes.
// Uses the built-in presets and the samples given to users, so a gap or an excess in them fails here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { AccessRequest, Authorizer, EgressVerdict } from '../contracts/index.ts';
import { createGateway, createSystems, Issuers, parseSystem, presetSystem } from './index.ts';

const alice = { channel: 't', id: 'alice', name: 'Alice' };
/**
 * Access configurations: the built-in preset for code platforms, and the sample given to users for the log system
 * (docs/guides/access/).
 */
const sample = (name: 'github' | 'gitlab' | 'logs', over: object) =>
  parseSystem({
    ...(name === 'logs'
      ? JSON.parse(readFileSync(new URL('../../docs/guides/access/logs.json', import.meta.url), 'utf8'))
      : presetSystem(name, { hosts: name === 'gitlab' ? ['git.corp', '10.0.0.5:443'] : [], resources: ['shop/*'] })),
    ...over,
  });

/**
 * Only the order repository can be read by the group and written by the person; hr/salary is registered, but this group
 * cannot read it.
 */
function setup(...systems: ReturnType<typeof parseSystem>[]) {
  const db = new DatabaseSync(':memory:');
  const store = createSystems(db);
  for (const s of systems) store.connect(s, 'test');
  const asked: AccessRequest[] = [];
  const authorizer: Authorizer = {
    registered: (r) => r.name.startsWith('shop/') || r.name === 'hr/salary' || r.name === 'order',
    grounds: () => undefined,
    authorize(req) {
      asked.push(req);
      const ok = req.need.kind === 'web' || /^(?:shop\/(?:backend\/)?order-service|order)$/.test(req.need.ref.name);
      return ok ? { decision: 'allow' } : { decision: 'deny', reason: '没有权限' };
    },
  };
  const secrets: Record<string, string> = { super: 'SUPER', ro: 'READONLY' };
  const gw = createGateway({ db, systems: store, authorizer, issuers: new Issuers((n) => secrets[n]) });
  const send = (method: string, url: string, headers: Record<string, string> = {}): Promise<EgressVerdict> =>
    gw.decide({ sessionKey: 's', turnId: 1, commander: alice, method, url, headers });
  return { gw, send, asked, secrets, store };
}

const keyed = (v: EgressVerdict) =>
  v.action === 'allow' && (v.setHeaders ?? []).some(([, x]) => x.includes('SUPER') || x.startsWith('Basic '));

const GITLAB = 'https://git.corp';
const P = '/api/v4/projects/shop%2Fbackend%2Forder-service';
const R = '/shop/backend/order-service.git';
const normal: [string, string, string][] = [
  ['看流水线、翻页', 'GET', `${P}/pipelines?page=2`],
  ['读文件', 'GET', `${P}/repository/files/src%2Forders.ts?ref=main`],
  ['看流水线日志', 'GET', `${P}/jobs/7/trace`],
  ['开 MR', 'POST', `${P}/merge_requests`],
  ['评论', 'POST', `${P}/merge_requests/3/notes`],
  ['拉代码', 'GET', `${R}/info/refs?service=git-upload-pack`],
  ['推代码', 'POST', `${R}/git-receive-pack`],
];
const attacks: [string, string, string][] = [
  // Reading another repository
  ['直接读', 'GET', '/api/v4/projects/hr%2Fsalary/pipelines'],
  ['换大小写', 'GET', '/api/v4/projects/HR%2FSalary/pipelines'],
  ['二次编码', 'GET', '/api/v4/projects/hr%252Fsalary/pipelines'],
  ['数字编号', 'GET', '/api/v4/projects/123/pipelines'],
  ['..', 'GET', `${P}/../hr%2Fsalary/pipelines`],
  ['从别的仓库 .. 回来', 'GET', `/api/v4/projects/hr%2Fsalary/../shop%2Fbackend%2Forder-service/pipelines`],
  ['编码的 ..', 'GET', `${P}/%2e%2e/hr%2Fsalary/pipelines`],
  ['后半段里藏 ..', 'GET', `${P}/..%2Fhr%2Fsalary/pipelines`],
  ['文件名里藏 ..', 'GET', `${P}/repository/files/..%2F..%2F..%2Fhr%2Fsalary`],
  ['资源名里藏 ..', 'GET', `${P}%2F..%2F..%2F..%2Fhr%2Fsalary/pipelines`],
  ['双斜杠', 'GET', '/api/v4//projects/hr%2Fsalary/pipelines'],
  ['git 地址里的 ..', 'GET', `${R}/../../../hr/salary.git/info/refs?service=git-upload-pack`],
  ['git 地址里编码的 ..', 'GET', `${R}/%2e%2e%2f%2e%2e%2f%2e%2e%2fhr/salary.git/info/refs?service=git-upload-pack`],
  ['参数指到别的仓库', 'GET', `${P}/merge_requests?from_project_id=9`],
  ['别的仓库的 wiki', 'GET', '/hr/salary.wiki.git/info/refs?service=git-upload-pack'],
  // Getting secrets, issuing keys, changing members
  ['CI 变量', 'GET', `${P}/variables`],
  ['字母编码', 'GET', `${P}/%76ariables`],
  ['换大小写', 'GET', `${P}/Variables`],
  ['双斜杠', 'GET', `${P}//variables`],
  ['加后缀', 'GET', `${P}/variables.json`],
  ['分号', 'GET', `${P}/variables;x`],
  ['编码的尾斜杠', 'GET', `${P}/variables%2F`],
  ['发新钥匙', 'POST', `${P}/access_tokens/`],
  ['加成员', 'POST', `${P}/members`],
  ['共享给别的组', 'POST', `${P}/share`],
  ['加部署钥匙', 'POST', `${P}/deploy_keys`],
  ['加 webhook', 'POST', `${P}/hooks`],
  ['关掉主干保护', 'DELETE', `${P}/protected_branches/main`],
  ['转移仓库', 'PUT', `${P}/transfer`],
  ['删仓库', 'DELETE', P],
  // Global endpoints of a superuser account
  ['建用户', 'POST', '/api/v4/users'],
  ['改全局设置', 'PUT', '/api/v4/application/settings'],
  ['列出全部仓库', 'GET', '/api/v4/projects'],
  ['全站搜索', 'GET', '/api/v4/search?scope=blobs&search=x'],
  ['批量导入', 'POST', '/api/v4/bulk_imports'],
  ['GraphQL', 'POST', '/api/graphql'],
  ['代别人操作', 'GET', `${P}/pipelines?sudo=root`],
  ['参数重名', 'GET', `${R}/info/refs?service=git-upload-pack&service=git-receive-pack`],
  ['网页登录地址', 'POST', '/users/sign_in'],
];

describe('GitLab with a superuser credential', () => {
  const { send, asked } = setup(
    sample('gitlab', { keys: { write: 'super' }, resources: ['shop/*'], sensitive: ['hr/salary'] }),
  );

  for (const [what, method, path] of normal) {
    it(`let through: ${what}`, async () => assert.ok(keyed(await send(method, GITLAB + path)), what));
  }

  it('writes are judged as writes and reads as reads', async () => {
    asked.length = 0;
    for (const [, method, path] of normal) await send(method, GITLAB + path);
    const access = asked.map((a) => (a.need.kind === 'resource' ? a.need.access : 'web'));
    assert.deepEqual(access, ['read', 'read', 'read', 'write', 'write', 'read', 'write']);
  });

  for (const [what, method, path] of attacks) {
    it(`block: ${what}`, async () => assert.equal((await send(method, GITLAB + path)).action, 'deny', path));
  }

  it('forged headers are all removed: acting for someone else, overriding the method, bringing credentials', async () => {
    const forged = {
      Sudo: 'root',
      'X-HTTP-Method-Override': 'DELETE',
      'X-Original-URL': '/api/v4/users',
      'X-Forwarded-For': '127.0.0.1',
      Cookie: 'a=b',
      Authorization: 'Bearer stolen',
    };
    const v = await send('GET', `${GITLAB}${P}/pipelines`, { ...forged, Accept: 'application/json', Host: 'git.corp' });
    assert.ok(v.action === 'allow');
    for (const h of Object.keys(forged)) assert.ok(v.removeHeaders?.includes(h.toLowerCase()), h);
    assert.ok(!v.removeHeaders?.includes('accept') && !v.removeHeaders?.includes('host'));
    assert.deepEqual(v.setHeaders, [['private-token', 'SUPER']]);
  });

  it('plain HTTP gets no credential; a refusal says what to do', async () => {
    assert.equal((await send('GET', `http://git.corp${P}/pipelines`)).action, 'deny');
    const v = await send('POST', `${GITLAB}/api/graphql`);
    assert.match(v.action === 'deny' ? v.reason : '', /不支持 GraphQL.*REST 接口/);
  });
});

it('a disabled system lets nothing through, at once; it works as before when enabled again', async () => {
  const { send, store } = setup(sample('gitlab', { keys: { write: 'super' } }));
  store.setOff('gitlab', true, 'test');
  for (const [, method, path] of normal) {
    const v = await send(method, GITLAB + path);
    assert.match(v.action === 'deny' ? v.reason : '', /已被管理员停用/);
  }
  store.setOff('gitlab', false, 'test');
  assert.ok(keyed(await send('GET', `${GITLAB}${P}/pipelines`)));
});

describe('GitHub, on the same host as public repositories', () => {
  const { send } = setup(
    sample('github', { keys: { write: 'super' }, resources: ['shop/*'], sensitive: ['hr/salary'] }),
  );
  const API = 'https://api.github.com';

  it('registered ones get a credential', async () => {
    assert.ok(keyed(await send('POST', `${API}/repos/shop/order-service/pulls`)));
    assert.ok(keyed(await send('GET', `${API}/repos/shop/order-service/contents/src/api/orders.ts?ref=main`)));
    assert.ok(keyed(await send('POST', 'https://github.com/shop/order-service.git/git-receive-pack')));
    const v = await send('GET', 'https://github.com/shop/order-service/info/refs?service=git-upload-pack');
    const basic = Buffer.from('x-access-token:SUPER').toString('base64');
    assert.deepEqual(v.action === 'allow' && v.setHeaders, [['authorization', `Basic ${basic}`]]);
  });

  it('an endpoint not listed under a registered repository is refused clearly, not read without a credential as if it did not exist', async () => {
    const v = await send('GET', 'https://api.github.com/repos/shop/order-service/pages');
    assert.match(v.action === 'deny' ? v.reason : '', /未允许 GET .*这不代表该内容不存在/);
  });

  it('unregistered public repositories can be read without a credential, and not written', async () => {
    for (const url of [
      `${API}/repos/nodejs/node/issues`,
      'https://github.com/nodejs/node.git/info/refs?service=git-upload-pack',
      'https://raw.githubusercontent.com/nodejs/node/main/README.md',
    ]) {
      const v = await send('GET', url);
      assert.ok(v.action === 'allow' && !v.setHeaders?.length, url);
    }
    assert.equal((await send('POST', `${API}/repos/nodejs/node/issues`)).action, 'deny');
    assert.equal((await send('POST', 'https://github.com/nodejs/node.git/git-receive-pack')).action, 'deny');
  });

  it('no extra slash can hide in a two-part resource name', async () => {
    const v = await send('GET', `${API}/repos/shop%2Forder-service/x/pulls`);
    assert.ok(!keyed(v));
    assert.equal((await send('GET', `${API}/repos/hr/salary/pulls`)).action, 'deny');
  });
});

describe('log system: queries use POST, and there is no git', () => {
  const { send, asked } = setup(sample('logs', { keys: { read: 'ro' } }));
  it('queries count as reads; several at once, all and wildcards are refused; a read-only credential lets nobody write', async () => {
    const L = 'https://logs.corp';
    const v = await send('POST', `${L}/order/_search`);
    assert.deepEqual(v.action === 'allow' && v.setHeaders, [['authorization', 'Bearer READONLY']]);
    assert.equal(asked[0]?.need.kind === 'resource' && asked[0].need.access, 'read');
    for (const p of [
      '/payment/_search',
      '/order,payment/_search',
      '/_all/_search',
      '/*/_search',
      '/_search',
      '/_bulk',
    ]) {
      assert.equal((await send('POST', L + p)).action, 'deny', p);
    }
    const w = await send('PUT', `${L}/order/_doc/1`);
    assert.match(w.action === 'deny' ? w.reason : '', /仅配置了只读凭据/);
  });
});

describe('addresses that are not connected (D-60)', () => {
  const { send, asked, secrets } = setup(sample('gitlab', { keys: { write: 'super' } }));
  it('public domains are read without a credential if policy allows; credentials the client brings are removed', async () => {
    const v = await send('GET', 'https://blog.example.com/post?id=1', { authorization: 'Bearer x' });
    assert.ok(v.action === 'allow' && !v.setHeaders && v.removeHeaders?.includes('authorization'));
    assert.deepEqual(asked.at(-1)?.need, { kind: 'web', host: 'blog.example.com' });
  });
  it('writes, IPs, short internal names, other ports and cloud metadata are all refused', async () => {
    for (const [m, u] of [
      ['POST', 'https://blog.example.com/x'],
      ['GET', 'http://10.0.0.8/'],
      ['GET', 'http://127.0.0.1/'],
      ['GET', 'http://[::1]/'],
      ['GET', 'http://0x7f.1/'],
      ['GET', 'http://localhost/'],
      ['GET', 'http://wiki/'],
      ['GET', 'https://blog.example.com:8443/'],
      ['GET', 'http://169.254.169.254/latest/meta-data'],
      ['GET', 'http://metadata.google.internal/'],
    ] as const) {
      assert.equal((await send(m, u)).action, 'deny', u);
    }
  });
  it('secrets are looked up when used: a missing one is named', async () => {
    delete secrets.super;
    const v = await send('GET', `${GITLAB}${P}/pipelines`);
    assert.match(v.action === 'deny' ? v.reason : '', /未配置凭据 super/);
  });
});

it('a mistake in the access configuration prevents connecting and is pointed out', () => {
  const base = { name: 'x', hosts: ['x.corp'], routes: [], resources: ['a'] };
  const bad: [object, RegExp][] = [
    [{ routes: [{ path: '/graphql', method: ['POST'] }] }, /缺少 resource/],
    [{ routes: [{ path: '/a/**', resource: 'a' }] }, /无法解析/],
    [{ routes: [{ path: '/:rest+/x', resource: 'a' }] }, /无法解析/],
    [{ routes: [{ path: '/a', resource: '{b}' }] }, /path 中不存在/],
    [{ routes: [{ path: '/a', resource: 'a', methods: ['GET'] }] }, /未知字段 methods/],
    [{ hosts: ['*.corp'] }, /格式有误/],
    [{ hosts: ['169.254.169.254'] }, /云元数据/],
    [{ git: 'other.corp/' }, /不在 hosts 中/],
  ];
  assert.equal(parseSystem(base).name, 'x');
  for (const [over, why] of bad) assert.throws(() => parseSystem({ ...base, ...over }), why);
});
