// What a tool's tool.json may say about verifying the connection, its category and signing in (D-79).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseTool } from './manifest.ts';

const tool = (m: object) => parseTool('x', [{ path: 'tool.json', content: JSON.stringify(m) }]);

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
