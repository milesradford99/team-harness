// Shared contract for connections (D-79): every built-in vendor must have a category, setup steps and a way to verify
// the connection; a new one that lacks any of these fails here.
// Two rules are about security: verifying a connection carries the credential, so it can only read, and only from the
// system's own address (INV-01, INV-08).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Connector, ConnectorField, ToolProcess } from '../../src/contracts/index.ts';
import { need, parseSystem, probe, TEMPLATES } from '../../src/gateway/index.ts';
import { BUILTINS, parseTool, Runs } from '../../src/tools/index.ts';

const VALUES = { appId: 'cli_x', url: 'https://ops.corp/base', address: '10.0.0.6:443', secret: 'x' };
const all: [string, Connector & { fields: ConnectorField[] }][] = Object.entries({ ...TEMPLATES, ...BUILTINS });
const tool = (m: object) => parseTool('x', [{ path: 'tool.json', content: JSON.stringify(m) }]);

describe('shared contract for connections', { concurrency: true }, () => {
  it('each has a category, a description and setup steps, with exactly one credential, marked as such; public information needs none', () => {
    for (const [id, c] of all) {
      assert.ok(c.category && c.category !== 'internal', id);
      assert.ok(c.vendor && c.about && c.prepare.length, id);
      assert.equal(c.fields.filter((f) => f.secret).length, c.category === 'public' ? 0 : 1, id);
    }
  });

  it('vendors covering many sites: each site has an address or website, verifying the connection and checking the sign-in use its own read-only commands, and the sign-in is on that site too', () => {
    for (const [id, b] of Object.entries(BUILTINS))
      for (const [name, s] of Object.entries(b.sites ?? {})) {
        // Sites reached directly list an address; sites opened in a browser list a website (D-93), and the platform no
        // longer connects to them directly.
        assert.ok(s.label && (s.browser ? s.browser.length && !s.hosts.length : s.hosts.length), name);
        const reads = [s.check, ...(s.logins ?? []).map((l) => l.check)];
        for (const c of reads) assert.ok(b.cli?.read.includes(c.slice(0, 2).join(' ')), `${id} ${c.join(' ')}`);
        for (const c of reads) assert.equal(c[0], name);
        assert.equal(!!s.browser, !!s.logins?.length, name);
        for (const { url } of s.logins ?? [])
          assert.ok(
            s.browser?.some((h) => `.${new URL(url).hostname}`.endsWith(`.${h}`)),
            url,
          );
        for (const c of [...(b.cli?.read ?? []), ...(b.cli?.write ?? [])])
          assert.ok(Object.hasOwn(b.sites ?? {}, c.split(' ')[0] as string), c);
      }
  });

  it('vendors connected by form: every endpoint matches a resource, malformed addresses are all blocked, and leaving out the internal address works too', () => {
    for (const [id, t] of Object.entries(TEMPLATES)) {
      const s = t.make(VALUES, false);
      assert.deepEqual([s.name, s.category], [id, t.category]);
      assert.deepEqual(probe(s), [], id);
      const closed = t.make({ ...VALUES, address: '' }, true);
      assert.deepEqual([closed.resources, closed.sensitive], [[], s.resources], id);
    }
  });

  it('monitoring is read-only: queries by POST count as reads, and write endpoints are not on the list', () => {
    const [p, g] = [TEMPLATES.prometheus?.make(VALUES, false), TEMPLATES.grafana?.make(VALUES, false)];
    assert.ok(p && g);
    const at = 'https://ops.corp/base/api';
    assert.equal(need(p, 'POST', `${at}/v1/query`)?.access, 'read');
    assert.equal(need(g, 'POST', `${at}/ds/query`)?.access, 'read');
    for (const s of [p, g]) assert.ok(s.routes.every((r) => !r.method || r.access === 'read'));
    assert.equal(need(g, 'POST', `${at}/dashboards/db`), undefined);
    assert.equal(need(p, 'POST', `${at}/v1/admin/tsdb/delete_series`), undefined);
  });

  it('INV-01: credentials never travel over plain HTTP; a wrong address is explained', () => {
    const make = (url: string, secret = '') => TEMPLATES.prometheus?.make({ ...VALUES, url, secret }, false);
    assert.throws(() => make('http://prometheus.corp:9090', 'x'), /明文 HTTP/);
    assert.equal(make('http://prometheus.corp:9090')?.keys, undefined);
    for (const bad of ['prometheus.corp', 'ftp://x.corp', 'https://a:b@x.corp', 'https://x.corp/?a=1'])
      assert.throws(() => make(bad), /地址应为完整的网址/, bad);
  });

  it("INV-01: verifying a connection can only go to the system's own listed read addresses", () => {
    const base = { name: 'a', hosts: ['a.corp'], api: '/api', resources: ['a'], keys: { read: 'a' } };
    const routes = [
      { path: '/ok', resource: 'a' },
      { path: '/ok', method: ['POST'], resource: 'a' },
    ];
    assert.equal(parseSystem({ ...base, routes, check: 'https://a.corp/api/ok' }).check, 'https://a.corp/api/ok');
    for (const check of [
      'https://evil.com/api/ok',
      'https://a.corp:8443/api/ok',
      'https://a.corp/api/other',
      'https://a.corp/api/../api/ok',
      'file:///etc/passwd',
      '/api/ok',
    ])
      assert.throws(() => parseSystem({ ...base, routes, check }), /check 应为/, check);
  });

  it('INV-08: verifying a connection can only read, and is no way around approval', () => {
    const cli = { command: 'cloud', read: ['* get*'] };
    assert.deepEqual(tool({ description: 'x', cli, check: ['vm', 'get-it'] }).check, ['vm', 'get-it']);
    assert.throws(() => tool({ description: 'x', cli, check: ['vm', 'delete'] }), /只读命令/);
    const one = (access: string, input = {}) => ({ description: 'x', access, input });
    const actions = {
      see: one('read'),
      drop: one('write'),
      show: one('read', { id: { type: 'string', description: '' } }),
    };
    const own = { description: 'x', run: ['x'], actions };
    assert.deepEqual(tool({ ...own, check: ['see'] }).check, ['see']);
    for (const name of ['drop', 'show', 'none']) assert.throws(() => tool({ ...own, check: [name] }), /只读动作/, name);
  });

  it('tools added by the team can state a category, and a wrong one is refused; built-in ones are set by the platform', () => {
    const own = { description: 'x', run: ['x'], actions: { a: { description: 'a', access: 'read' } } };
    assert.equal(tool({ ...own, category: 'monitor' }).category, 'monitor');
    assert.throws(() => tool({ ...own, category: 'other' }), /category/);
    const db = { DB_NAME: 'a', DB_USER: 'a' };
    const pg = { description: 'x', use: 'postgres', connect: { DB: 'a.corp:1' }, env: db, keys: { DB_PASSWORD: 'a' } };
    assert.equal(tool(pg).category, 'database');
    assert.throws(() => tool({ ...pg, category: 'cloud' }), /由平台提供/);
  });

  it('INV-22: sign-in authorization is only for MCP services over HTTPS and cannot be combined with a token; only built-in tools that support it can use it', () => {
    const own = { description: 'x', mcp: { url: 'https://a.corp/mcp' }, connect: { MCP: 'a.corp:443' }, login: {} };
    const wiki = { ...own, actions: { find: { access: 'read' } } };
    assert.deepEqual(tool(wiki).login, {});
    const http = { mcp: { url: 'http://a.corp/mcp' }, connect: { MCP: 'a.corp:80' } };
    assert.throws(() => tool({ ...wiki, ...http }), /只能用于通过 HTTPS 地址连接的 MCP 服务/);
    assert.throws(() => tool({ ...wiki, mcp: { command: ['x'] } }), /只能用于通过 HTTPS/);
    assert.throws(() => tool({ ...wiki, keys: { TOKEN: 'a' } }), /只能写一个/);
    assert.throws(() => tool({ description: 'x', use: 'slack', login: {} }), /内置工具 slack 不支持登录授权/);
  });

  it('INV-22: the token from signing in to Notion goes to the tool process as an access token and nothing else does; it knows who signed in', async () => {
    const seen: ToolProcess[] = [];
    const runner = {
      run: async (p: ToolProcess) => {
        seen.push(p);
        return { code: 0, out: '[]', err: '', stopped: undefined };
      },
      install: async () => {},
    } as unknown as ConstructorParameters<typeof Runs>[0];
    const runs = new Runs(runner, (k) => (k === 'notion' ? 'pasted' : undefined), {
      problem: () => undefined,
      token: async () => 'issued',
    });
    for (const [more, token] of [
      [{ login: {} }, 'issued'],
      [{ keys: { TOKEN: 'notion' } }, 'pasted'],
    ] as const) {
      await runs.offered(tool({ description: 'x', use: 'notion', ...more }));
      const p = seen.at(-1);
      const TH_MCP = '{"url":"https://mcp.notion.com/mcp"}';
      assert.deepEqual(p?.env, { TOKEN: token, TH_MCP, TEAM_HARNESS_LANGUAGE: 'zh' });
      assert.deepEqual(p?.connect, { MCP: 'mcp.notion.com:443' });
    }
    assert.throws(() => tool({ description: 'x', use: 'notion' }), /还需要：.*TOKEN/);
    const who = BUILTINS.notion?.signIn?.who;
    const self = {
      workspace: { id: 'w', name: '示例团队' },
      user: { id: 'u', name: '机器人', email: 'bot@example.com' },
    };
    assert.equal(who?.read(JSON.stringify(self)), '机器人（bot@example.com），工作区 示例团队');
    assert.equal(who?.read('{}'), undefined);
    const { actions } = tool({ description: 'x', use: 'notion', login: {} });
    assert.equal(actions[who?.action ?? '']?.access, 'read');
    for (const n of ['notion-delete-pages', 'notion-connector-search', 'notion-ai-search']) assert.ok(!actions[n], n);
  });
});
