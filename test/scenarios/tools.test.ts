// Server-side tools (D-79) with a real service, sandbox and Claude Code, and a mock model:
// - the agent learns from the system prompt which tools there are, and uses `th` to look up usage and call them; the
//   program gets the credential and the agent does not (INV-01, INV-17).
// - admins decide what a group can use (INV-04); writes need approval for that set of parameters, which is gone after
//   one run (INV-08).
// - the owner comes only from the channel (INV-07), and every call is recorded (INV-05).
//
// Needs Linux, bubblewrap, socat, ripgrep and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type BrainProcess, CLI, NODE_ARGS } from '../support/brain.ts';
import { bash, Lab, rows, setupAccess, TURN_END, th, turn, writeSecrets } from '../support/lab.ts';

import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab([[/The access that was missing before has been approved/, 'refund']]);
let dataDir = '';
let b: BrainProcess;

/** Two actions, one in shell and one in Node, that both print the credential: it should be hidden in the result. */
const MAIN = `import { readFileSync } from 'node:fs';
const input = JSON.parse(readFileSync(0, 'utf8'));
const action = process.argv.at(-1);
if (action === 'rows') for (let i = 1; i <= input.count; i++) console.log(i + ',订单' + i);
if (action === 'refund') console.log('已退款 ' + process.env.ARG_ID + ' ' + input.amount + ' ' + process.env.API_KEY);
if (action === 'count') console.log(input.sheet, readFileSync(process.env.ARG_SHEET, 'utf8').split('\\n').length);
if (action === 'boom') { console.error('坏了 ' + process.env.API_KEY); process.exit(3); }
`;
const MANIFEST = {
  description: '订单系统',
  run: ['node', 'main.mjs'],
  keys: { API_KEY: 'orders' },
  actions: {
    rows: { description: '列出订单', access: 'read', input: { count: { type: 'number', description: '多少行' } } },
    count: { description: '数行', access: 'read', input: { sheet: { type: 'file', description: '表格' } } },
    boom: { description: '总是失败', access: 'read' },
    refund: {
      description: '给一个订单退款',
      access: 'write',
      input: { id: { type: 'string', description: '订单号' }, amount: { type: 'number', description: '金额' } },
    },
  },
};

function toolDir(name: string, manifest: object, files: Record<string, string> = {}) {
  const dir = join(lab.dir('tool-'), name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'tool.json'), JSON.stringify(manifest));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

/** Runs a command in the sandbox and returns the result it saw. */
async function run(command: string, name = 'cmd') {
  lab.scripts[name] = bash(command, '做完了 {{result}}');
  const said = await turn(b, `SCRIPT:${name}`);
  return lab.mock.requests.findLast((r) => r.script === name && r.lastToolResult !== undefined)?.lastToolResult ?? said;
}
const calls = () => rows(dataDir, 'SELECT * FROM tool_calls ORDER BY id');

before(async () => {
  await lab.start('curl');
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { orders: SECRET });
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main', 'open terminal:other']);
  const enable = (dir: string, level: string) => th(dataDir, ['tool', 'enable', dir, '--for', level, '--yes']);
  enable(toolDir('orders', MANIFEST, { 'main.mjs': MAIN }), 'all');
  const only = { ...MANIFEST, description: '只给别的群', keys: {} };
  enable(toolDir('finance', only, { 'main.mjs': MAIN }), 'terminal:other');
  b = lab.brain({ dataDir, user: 'dev-alice' });
});
after(() => lab.close());

describe('server-side tools', { timeout: 300_000 }, () => {
  it('from the catalog to the usage to a call; large results can be saved to a file; what a group cannot use is not shown (INV-04)', async () => {
    const out = await run(
      'th list; echo ---; th search 退款; echo ---; th help orders; echo ---; th orders rows --count 5000 > o.csv; wc -l < o.csv; tail -1 o.csv; th finance rows --count 1',
    );
    assert.match(out, /orders: 订单系统 \(rows, count, boom, refund \(write\)\)/);
    assert.match(out, /th orders refund --id <text> --amount <number>/);
    assert.match(out, /5000\n5000,订单5000/);
    assert.match(out, /没有名为 finance 的工具/);
    const system = lab.mock.requests.findLast((r) => r.script === 'cmd')?.raw ?? '';
    assert.match(system, /# Server-side tools/);
    assert.match(system, /- orders: 订单系统/);
    assert.doesNotMatch(system, /只给别的群/);
  });

  it('a file as a parameter: the program gets its content; a directory or a file outside the workspace is explained', async () => {
    const out = await run(
      "mkdir -p in; printf 'a\\nb' > 'in/表 1.csv'; th orders count --sheet 'in/表 1.csv'; th orders count --sheet in; th orders count --sheet /etc/hostname",
    );
    assert.match(out, /th-files\/sheet\/表 1\.csv 2\n/);
    assert.equal(out.match(/--sheet 应为工作区中的文件/g)?.length, 2, out);
  });

  it('wrong parameters are pointed out with the usage, and nothing runs', async () => {
    const before = calls().length;
    const out = await run('th orders rows --count abc; th orders rows; th orders rows --count 1 --x 1; th orders nope');
    for (const said of [/--count 应为数字/, /缺少参数 --count/, /无法识别 --x/, /没有名为 nope 的动作/])
      assert.match(out, said);
    assert.equal(calls().length, before);
  });

  it("INV-01: the credential cannot be found in the agent's sandbox and is hidden even when a tool prints it; the reason for a failure is visible", async () => {
    const out = await run('env; cat ~/.. 2>/dev/null; th orders boom; echo "退出码 $?"');
    assert.match(out, /坏了 \*\*\*/);
    assert.match(out, /退出码 1/);
    const everything = lab.mock.requests.map((r) => r.raw).join('') + b.output + JSON.stringify(calls());
    assert.ok(!everything.includes(SECRET));
  });

  it("INV-07: forging the marker or changing the address does not help; the owner is this turn's requester (INV-05)", async () => {
    const out = await run(
      `printf '4\\0orders\\0rows\\0--count\\0001\\0' | curl -s -H 'x-th-tools: forged' --data-binary @- $TH_TOOLS_URL/th; ` +
        'curl -s $TH_TOOLS_URL/th; curl -s -X POST -d x $TH_TOOLS_URL/other; echo "地址 $TH_TOOLS_URL 完"',
    );
    assert.match(out, /1,订单1/);
    assert.equal(out.match(/服务端工具仅支持通过 th 命令调用/g)?.length, 2);
    const last = calls().at(-1);
    assert.equal(last?.commander, 'terminal:dev-alice');
    assert.equal(last?.outcome, 'ok');
    assert.equal(last?.keys, 'orders');
    assert.ok(Number(last?.bytes) > 0);

    // Another process on this machine connecting directly has no marker from the gateway and is always refused.
    const port = /地址 http:\/\/0\.0\.0\.0:(\d+) 完/.exec(out)?.[1];
    for (const headers of [{}, { 'x-th-tools': 'forged' }] as Record<string, string>[]) {
      const r = await fetch(`http://127.0.0.1:${port}/th`, { method: 'POST', body: 'list\0', headers });
      assert.deepEqual([r.status, await r.text()], [403, '仅接受经过 Team Harness 网关的请求\n']);
    }
  });

  it('INV-08: a write opens a request whose card lists every parameter; once approved it runs once, only with those parameters', async () => {
    // The turn that runs again: first with another amount, then with the approved parameters, then once more.
    lab.scripts.refund = bash(
      'th orders refund --id A1 --amount 999; th orders refund --id A1 --amount 100; th orders refund --amount 100 --id A1',
      '重做：{{result}}',
    );
    const from = b.output.length;
    const first = await run('th orders refund --id A1 --amount 100');
    assert.match(first, /dev-alice 没有 tools\/orders 的写入权限.*已提交申请/);
    const line = await b.waitFor(
      /^\[私聊 ops-carol\] 卡片 [A-Z2-9]{6}: .*dev-alice 申请执行 orders refund/,
      30_000,
      from,
    );
    const id = /卡片 ([A-Z2-9]{6}):/.exec(line)?.[1] as string;
    await b.waitFor(new RegExp(`卡片 ${id}: 拒绝：`), 30_000, from);
    const card = b.output.slice(b.output.indexOf(line, from));
    assert.match(card, /id：A1\n.*amount：100\n/);
    const click = b.output.length;
    b.send('/as ops-carol');
    b.send(`/click ${id} once`);
    await b.waitFor(TURN_END, 120_000, click);
    b.send('/as dev-alice');
    const redo = lab.mock.requests.findLast((r) => r.script === 'refund' && r.lastToolResult)?.lastToolResult ?? '';
    assert.equal(redo.match(/已退款 A1 100 \*\*\*/g)?.length, 1, redo);
    const writes = calls().filter((c) => c.action === 'refund');
    assert.deepEqual(
      writes.map((c) => [c.outcome, JSON.parse(String(c.params_json)).amount, c.granted_by]),
      [
        ['denied', '100', ''],
        ['denied', '999', ''],
        ['ok', '100', 'terminal:ops-carol'],
        ['denied', '100', ''],
      ],
    );
    assert.equal(writes[2]?.ticket, id);
  });

  it('disabling works at once; with chosen groups, those groups can use it', async () => {
    th(dataDir, ['tool', 'off', 'orders']);
    assert.match(await run('th orders rows --count 1'), /没有名为 orders 的工具/);
    th(dataDir, ['tool', 'on', 'orders']);
    th(dataDir, ['tool', 'for', 'finance', '--for', 'terminal:main']);
    assert.match(await run('th finance rows --count 1'), /1,订单1/);
  });

  it('admin console: shows calls and the names of credentials, adds built-in tools, and disabling works at once', async () => {
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
    try {
      assert.match(text((await web.open('connections')).body), /orders 订单系统 .*已启用.*所有已启用的群组/);
      const one = await web.open('tools/orders');
      assert.match(text(one.body), /凭据 orders（API_KEY）.*refund 写入.*成功.*ops-carol/);
      assert.ok(!one.body.includes(SECRET));
      const form = { use: 'postgres', name: 'shop-db', description: '店铺库', level: 'named' };
      const fields = { 'connect.DB': 'db.corp:5432', 'env.DB_NAME': 'shop', 'env.DB_USER': 'ro', 'env.DB_TLS': 'off' };
      await web.open('tools/add/postgres');
      const lacks = await web.press('tool-add', { ...form, ...fields });
      assert.match(text(lacks.body), /请填写凭据/);
      assert.match(lacks.body, /value="店铺库"/);
      const made = await web.press('tool-add', { ...form, ...fields, 'keys.DB_PASSWORD': 'shoppass-1' });
      assert.equal(made.at, 'tools/shop-db');
      assert.match(text(made.body), /已启用工具 shop-db.*验证未通过：.*db\.corp:5432（DB）.*尚未指定群组/);
      assert.ok(!made.body.includes('shoppass-1'));
      const failed = await web.press('tool-check', { name: 'shop-db' });
      assert.match(text(failed.body), /验证未通过/, 'really connects once, and says so when it cannot');
      assert.match(text((await web.open('keys')).body), /shop-db 用于 工具 shop-db/);
      assert.match(await run('th shop-db schema'), /没有名为 shop-db 的工具/);

      const pasted = { ...form, name: '', description: '仓库库', group: 'terminal:main' };
      assert.match((await web.open('tools/add/postgres')).body, /<details><summary>.*?逐项填写/);
      const half = await web.press('tool-add', { ...pasted, 'connect.DB': 'db.corp:5432' });
      assert.match(text(half.body), /请粘贴连接串，或填写数据库名/);
      assert.match(
        half.body,
        /<details open><summary>.*?逐项填写[\s\S]*value="db\.corp:5432"/,
        'what was filled in stays open',
      );
      const wrong = await web.press('tool-add', { ...pasted, paste: 'mysql://ro:pasted-1@db.corp/stock' });
      assert.match(text(wrong.body), /连接串应以 postgresql:\/\/ 开头。连接串含有密码，没有保留，请重新粘贴/);
      assert.match(wrong.body, /value="terminal:main" checked/, 'the chosen groups are kept');
      const paste = 'postgresql://ro:pasted-1@db.corp/Stock_1?sslmode=require';
      const quick = await web.press('tool-add', { ...pasted, paste });
      assert.equal(quick.at, 'tools/stock-1', "without a name, uses the database's name");
      assert.match(text(quick.body), /DB_TLS.*require/);
      assert.ok(![wrong, quick].some((p) => p.body.includes('pasted-1')));
      const stored = rows(dataDir, "SELECT * FROM tools WHERE name = 'stock-1'");
      assert.ok(!JSON.stringify(stored).includes('pasted-1'), 'the password is only in the credentials');
      assert.match(await run('th list'), /stock-1: 仓库库/, 'groups chosen in the form can use it right away');
      const addOpencli = await web.open('tools/add/opencli');
      const page = text(addOpencli.body);
      assert.match(
        page,
        /多数站点不需要账号.*免登录站点.*东方财富 eastmoney.*需登录站点（浏览器）.*小红书 xiaohongshu/,
      );
      assert.match(addOpencli.body, /type="checkbox" name="resources" value="twitter"/);
      assert.match(addOpencli.body, /type="checkbox" name="resources" value="reddit"/);
      assert.match(addOpencli.body, /type="checkbox" name="resources" value="youtube"/);
      const site = { use: 'opencli', name: 'opencli', description: '公开信息', level: 'named' };
      const empty = await web.press('tool-add', site);
      assert.match(text(empty.body), /请至少选择一个站点/);
      const typo = await web.press('tool-add', { ...site, resources: '36kr eastmony' });
      assert.match(text(typo.body), /没有站点 eastmony/);
      const list = await web.open('connections');
      assert.match(list.body, /do\/tool-check[\s\S]*do\/tool-turn[\s\S]*do\/tool-drop/);
      const checked = await web.press('tool-check', { name: 'stock-1' });
      assert.deepEqual([checked.at, /stock-1：验证未通过/.test(text(checked.body))], ['connections', true]);
      const dropped = await web.press('tool-drop', { name: 'stock-1' });
      assert.match(text(dropped.body), /已移除 stock-1/);
      const off = await web.press('tool-turn', { name: 'orders', off: '1' });
      assert.deepEqual([off.at, /已停用 orders/.test(text(off.body))], ['connections', true]);
      assert.match(await run('th orders rows --count 1'), /没有名为 orders 的工具/);
      await web.press('tool-turn', { name: 'orders' });
      assert.match(await run('th orders rows --count 1'), /1,订单1/);
    } finally {
      await web.stop();
    }
  });
});
