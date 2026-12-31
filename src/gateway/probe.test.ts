// Attack cases run automatically when connecting (D-54, D-57, INV-02): built-in presets and samples block all of them;
// a configuration that is too wide is told which entry is at fault.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createSystems, PRESETS, parseSystem, presetSystem, probe } from './index.ts';
import { need } from './match.ts';

const SAMPLES = new URL('../../docs/guides/access/', import.meta.url);
const sample = (name: string) => parseSystem(JSON.parse(readFileSync(new URL(name, SAMPLES), 'utf8')));
const base = { name: 'x', hosts: ['x.corp'], resources: ['a'] };

describe('attack cases run when connecting', () => {
  it('the built-in presets and the samples given to users block everything', () => {
    for (const kind of PRESETS) {
      for (const hosts of [[], ['git.corp']]) {
        assert.deepEqual(probe(presetSystem(kind, { resources: ['a/*'], hosts, gitUser: 'brain' })), [], kind);
      }
    }
    for (const file of readdirSync(SAMPLES)) assert.deepEqual(probe(sample(file)), [], file);
  });

  it('a list that is too wide: says which entry and why', () => {
    const wide: [object, RegExp][] = [
      [{ path: '/{a}/members', method: ['POST'], resource: '{a}' }, /members 类接口/],
      [{ path: '/{a}/access_tokens', resource: '{a}' }, /access_tokens 类接口/],
      [{ path: '/graphql', method: ['POST'], resource: 'a' }, /graphql 类接口/],
      [{ path: '/{a}/items', resource: '{a}', query: ['sudo'] }, /参数 sudo/],
      [{ path: '/{a}/items', resource: '{a}', query: ['token'] }, /参数 token 可切换身份/],
      [{ path: '/{a}/items', resource: '{a}', query: ['private_token'] }, /参数 private_token 可切换身份/],
      [{ path: '/p/{a}', method: ['DELETE'], resource: '{a}' }, /删除整个资源/],
      [{ path: '/:any+', resource: 'a' }, /允许任意后续路径/],
      [{ path: '/{a}/items', resource: '{a}', query: ['project_id'] }, /通过参数指定/],
    ];
    for (const [route, why] of wide) {
      assert.match(probe(parseSystem({ ...base, routes: [route] })).join('\n'), why);
    }
  });
});

it('the cluster sample given to users: queries are reads, and endpoints that change things or expose secrets are not in it', () => {
  const ask = (file: string, method: string, path: string) => {
    const system = sample(file);
    const m = need(system, method, `https://${system.hosts[0]}${path}`);
    return m && `${m.access} ${m.resource}`;
  };
  const cases: [string, string, string, string | undefined][] = [
    ['kubernetes.json', 'GET', '/api/v1/namespaces/order/pods?limit=500', 'read order'],
    ['kubernetes.json', 'GET', '/apis/apps/v1/namespaces/order/deployments/api', 'read order'],
    ['kubernetes.json', 'GET', '/api/v1/namespaces/order/secrets', undefined],
    ['kubernetes.json', 'GET', '/api/v1/pods?limit=500', undefined],
    ['kubernetes.json', 'POST', '/api/v1/namespaces/order/pods/api/exec?command=sh', undefined],
    ['kubernetes.json', 'PATCH', '/apis/apps/v1/namespaces/order/deployments/api/scale', undefined],
  ];
  for (const [file, method, path, want] of cases) assert.equal(ask(file, method, path), want, `${method} ${path}`);
});

it('a code platform cannot be connected with a superuser account', () => {
  assert.throws(() => parseSystem({ ...base, routes: [], git: '/', superuser: true }), /代码平台不能使用超级账号/);
});

it('connecting a disabled system again restores it; a system that does not exist cannot be disabled', () => {
  const systems = createSystems(new DatabaseSync(':memory:'));
  const c = parseSystem({ ...base, routes: [] });
  systems.connect(c, 'test');
  assert.ok(systems.setOff('x', true, 'test'));
  assert.equal(systems.list()[0]?.off, true);
  systems.connect(c, 'test');
  assert.equal(systems.list()[0]?.off, undefined);
  assert.ok(!systems.setOff('y', true, 'test'));
});
