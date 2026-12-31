// Server-side tools and call records for trying the admin console (D-79).
import type { DatabaseSync } from 'node:sqlite';
import { ToolAdmin, ToolDrafts } from '../../src/brain/index.ts';
import { Secrets } from '../../src/config/index.ts';
import { createEgressLog } from '../../src/gateway/index.ts';
import { parseTool, ToolStore } from '../../src/tools/index.ts';
import { say } from './demo-words.ts';

/** Server-side tools: three built-in, one written by the team, one still waiting for confirmation, and some calls. */
export function tools(db: DatabaseSync, dataDir: string, last: number) {
  const admin = new ToolAdmin(db, 'feishu:on_p0');
  const make = (name: string, manifest: object, files: Record<string, string> = {}) =>
    parseTool(name, [
      { path: 'tool.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
      ...Object.entries(files).map(([path, content]) => ({ path, content })),
    ]);
  const orders = make('orders-db', {
    description: say`订单库：订单、支付和退款记录`,
    use: 'postgres',
    connect: { DB: 'orders-db.corp:5432' },
    env: { DB_NAME: 'orders', DB_USER: 'readonly' },
    keys: { DB_PASSWORD: 'orders-db' },
  });
  const aliyun = make('aliyun', {
    description: say`阿里云：日志、监控和服务器`,
    use: 'aliyun',
    env: { ALIBABA_CLOUD_REGION_ID: 'cn-hangzhou', ALIBABA_CLOUD_ACCESS_KEY_ID: 'LTAI5tDemo' },
    keys: { ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'aliyun' },
    resources: ['sls', 'cms', 'ecs'],
  });
  const aws = make('aws', {
    description: say`亚马逊云：海外站的日志和监控`,
    use: 'aws',
    env: { AWS_REGION: 'ap-southeast-1', AWS_ACCESS_KEY_ID: 'AKIADEMO' },
    keys: { AWS_SECRET_ACCESS_KEY: 'aws' },
    resources: ['logs', 'cloudwatch'],
  });
  const refund = {
    description: say`订单后台：查询和退款`,
    run: ['python3', 'main.py'],
    keys: { TOKEN: 'order-admin' },
    connect: { API: 'order-admin.corp:443' },
    actions: {
      show: {
        description: say`查询一个订单的状态和支付流水`,
        access: 'read',
        input: { id: { type: 'string', description: say`订单号` } },
      },
      refund: {
        description: say`给一个订单退款`,
        access: 'write',
        input: {
          id: { type: 'string', description: say`订单号` },
          amount: { type: 'number', description: say`金额，单位元` },
        },
      },
    },
  };
  const code = (n: number) =>
    say`import json, os, sys, urllib.request\n\nargs = json.load(sys.stdin)\nbase = "https://" + os.environ["API_ADDR"]\n# 第 ${n} 版\nprint(json.dumps(args))\n`;
  admin.enable(aliyun, 'all');
  admin.enable(aws, 'all');
  admin.enable(orders, 'named');
  admin.allow('orders-db', 'feishu:oc_g0');
  admin.enable(make('order-admin', refund, { 'main.py': code(1) }), 'all');
  const next = { ...refund, connect: { ...refund.connect, PAY: 'pay.corp:443' } };
  const files = make('order-admin', next, { 'main.py': code(2) }).files;
  new ToolDrafts(db, new Secrets(dataDir)).check([{ name: 'order-admin', files }]);
  const store = new ToolStore(db);
  const call = { sessionKey: 's', bytes: 1840, ms: 420, reason: '', grantedBy: '', ticket: '' };
  const sql = "SELECT status, count(*) FROM orders\nWHERE created_at > now() - interval '1 day'\nGROUP BY status";
  for (let i = 0; i < 24; i++) {
    const [tool, action, params, keys] =
      i % 3
        ? (['orders-db', 'query', { sql }, 'orders-db'] as const)
        : (['order-admin', 'show', { id: `A${1000 + i}` }, 'order-admin'] as const);
    const failed = i === 7 ? { outcome: 'failed' as const, reason: 'column "state" does not exist' } : {};
    store.record({
      ...{
        ...call,
        tool,
        action,
        params,
        keys,
        resource: `tools/${tool}`,
        access: 'read',
        outcome: 'ok',
        turnId: last - 30 + i,
      },
      ...{ commander: `feishu:on_p${i % 4}`, ...failed },
    });
  }
  for (let i = 0; i < 31; i++) {
    const params = { 命令: `aliyun sls query --project shop --logstore order-service --query 'level: ERROR'` };
    const sls = {
      tool: 'aliyun',
      action: 'sls query',
      resource: 'tools/aliyun/sls',
      access: 'read',
      keys: 'aliyun',
    } as const;
    const who = { commander: `feishu:on_p${i % 5}`, turnId: last - 40 + i };
    store.record({ ...call, ...sls, ...who, params, outcome: 'ok' });
  }
  const write = {
    ...call,
    tool: 'order-admin',
    action: 'refund',
    resource: 'tools/order-admin',
    access: 'write' as const,
  };
  const params = { id: 'A1021', amount: '128' };
  const who = { commander: 'feishu:on_p2', turnId: last - 3, params };
  store.record({
    ...write,
    ...who,
    outcome: 'denied',
    reason: say`没有写入权限，已提交申请`,
    bytes: 0,
    ms: 0,
    keys: '',
  });
  store.record({
    ...write,
    ...who,
    outcome: 'ok',
    keys: 'order-admin',
    grantedBy: 'feishu:on_p0',
    ticket: 'A2BC4D',
    bytes: 42,
  });
  const log = createEgressLog(db);
  for (const [host, times] of [
    ['kibana.corp', 14],
    ['sentry.corp', 6],
    ['jira.corp', 3],
  ] as const)
    for (let i = 0; i < times; i++) {
      const at = { sessionKey: 's', turnId: 0, commander: `feishu:on_p${i % 3}`, method: 'GET', host, path: '/api' };
      log.record({
        ...at,
        verdict: 'deny',
        reason: say`该主机未接入`,
        action: '',
        credential: '',
        ticket: '',
        grantedBy: '',
      });
    }
}
