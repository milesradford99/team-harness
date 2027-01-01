// The rules of systems connected by form (D-79): what each template produces, and where a credential may go (INV-01).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { need, parseSystem, probe, TEMPLATES } from './index.ts';

const VALUES = { appId: 'cli_x', url: 'https://ops.corp/base', address: '10.0.0.6:443', secret: 'x' };

test('vendors connected by form: every endpoint matches a resource, malformed addresses are all blocked, and leaving out the internal address works too', () => {
  for (const [id, t] of Object.entries(TEMPLATES)) {
    const s = t.make(VALUES, false);
    assert.deepEqual([s.name, s.category], [id, t.category]);
    assert.deepEqual(probe(s), [], id);
    const closed = t.make({ ...VALUES, address: '' }, true);
    assert.deepEqual([closed.resources, closed.sensitive], [[], s.resources], id);
  }
});

test('monitoring is read-only: queries by POST count as reads, and write endpoints are not on the list', () => {
  const [p, g] = [TEMPLATES.prometheus?.make(VALUES, false), TEMPLATES.grafana?.make(VALUES, false)];
  assert.ok(p && g);
  const at = 'https://ops.corp/base/api';
  assert.equal(need(p, 'POST', `${at}/v1/query`)?.access, 'read');
  assert.equal(need(g, 'POST', `${at}/ds/query`)?.access, 'read');
  for (const s of [p, g]) assert.ok(s.routes.every((r) => !r.method || r.access === 'read'));
  assert.equal(need(g, 'POST', `${at}/dashboards/db`), undefined);
  assert.equal(need(p, 'POST', `${at}/v1/admin/tsdb/delete_series`), undefined);
});

test('INV-01: credentials never travel over plain HTTP; a wrong address is explained', () => {
  const make = (url: string, secret = '') => TEMPLATES.prometheus?.make({ ...VALUES, url, secret }, false);
  assert.throws(() => make('http://prometheus.corp:9090', 'x'), /明文 HTTP/);
  assert.equal(make('http://prometheus.corp:9090')?.keys, undefined);
  for (const bad of ['prometheus.corp', 'ftp://x.corp', 'https://a:b@x.corp', 'https://x.corp/?a=1'])
    assert.throws(() => make(bad), /地址应为完整的网址/, bad);
});

test("INV-01: verifying a connection can only go to the system's own listed read addresses", () => {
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
