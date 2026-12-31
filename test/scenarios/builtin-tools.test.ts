// Built-in tools and the MCP bridge (D-79): real programs in a real tool sandbox, facing real databases and mock
// services.
// What may be used and what needs approval is in tools.test.ts; this only checks that the programs themselves work.
//
// Needs Linux, bubblewrap, socat and openssl, and cannot run as root. Skips the matching group without PostgreSQL or
// MySQL.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createToolRunner } from '../../src/executor/index.ts';
import { parseTool, Runs, type Tool } from '../../src/tools/index.ts';
import { until } from '../support/brain.ts';
import { Lab, NO_LOGINS } from '../support/lab.ts';
import { testPort } from '../support/ports.ts';

const KEYS: Record<string, string> = { db: 'dbpass_123456', app: 'appsecret_123456' };
const lab = new Lab();
let runs: Runs;
let ca = '';
let api = '';
let server: Server;
const asked: { method: string; path: string; auth: string; body: unknown }[] = [];
/** A mock service: `method path` → what to answer. */
const replies: Record<string, unknown> = {};

const tool = (manifest: object, files: Record<string, string> = {}) =>
  parseTool('t', [
    { path: 'tool.json', content: JSON.stringify({ description: '测试', ...manifest }) },
    ...Object.entries(files).map(([path, content]) => ({ path, content })),
  ]);
const call = (t: Tool, action: string, input: Record<string, string | number | object> = {}) =>
  runs.run(t, action, { input, shown: {} });
const ok = async (...a: Parameters<typeof call>) => {
  const r = await call(...a);
  assert.ok(r.ok, r.text);
  return r.text;
};
const fails = async (...a: Parameters<typeof call>) => {
  const r = await call(...a);
  assert.ok(!r.ok, `should fail: ${r.text}`);
  return r.text;
};

before(async () => {
  await lab.start('openssl');
  const dir = lab.dir('ca-');
  const [key, cert] = [join(dir, 'k'), join(dir, 'c')];
  const subject = ['-subj', '/CN=x', '-addext', 'subjectAltName=IP:127.0.0.1'];
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', cert];
  execFileSync('openssl', [...args, ...subject], { stdio: 'ignore' });
  ca = readFileSync(cert, 'utf8');
  server = createServer({ key: readFileSync(key), cert: ca }, async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const { pathname } = new URL(req.url ?? '/', 'https://x');
    const said = Buffer.concat(chunks).toString();
    const auth = String(req.headers.authorization ?? req.headers['private-token'] ?? '');
    asked.push({
      method: req.method ?? '',
      path: pathname,
      auth,
      body: /json/.test(req.headers['content-type'] ?? '') ? JSON.parse(said) : said,
    });
    const reply = replies[`${req.method} ${pathname}`];
    res.writeHead(reply === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply ?? { message: 'Not Found' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  api = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  runs = new Runs(createToolRunner(lab.dir('d-')), (k) => KEYS[k], NO_LOGINS);
});
after(async () => {
  server.close();
  await lab.close();
});

const listening = (port: number) => {
  try {
    execFileSync('socat', ['-u', 'OPEN:/dev/null', `TCP:127.0.0.1:${port}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const have = (...files: string[]) => files.find((f) => existsSync(f));

/** Both databases should behave the same. */
async function readsOnly(t: Tool, slow: string) {
  assert.match(await ok(t, 'schema'), /^table,kind,approx_rows,comment\n(.*\n)*.*orders,.*订单表/);
  assert.match(await ok(t, 'schema', { table: 'orders' }), /id,(integer|int.*),not null,\n.*note,text,,备注\n/);
  assert.match(await fails(t, 'schema', { table: 'nope' }), /没有名为 nope 的表/);
  const sql = "SELECT id, note FROM orders WHERE note <> '' ORDER BY id";
  assert.equal(await ok(t, 'query', { sql, limit: 2 }), 'id,note\n1,"第一,单"\n2,"有""引号"""\n');
  assert.match(await fails(t, 'query', { sql: 'SELECT * FROM nope' }), /nope/);
  assert.match(await fails(t, 'query', { sql, limit: 10_001 }), /limit 应为/);
  // The account itself can write; the read-only transaction and one statement at a time are what stop it.
  for (const bad of [
    "INSERT INTO orders VALUES (9, '写入')",
    'DELETE FROM orders',
    'DROP TABLE orders',
    "COMMIT; INSERT INTO orders VALUES (9, '写入')",
    "SELECT 1; INSERT INTO orders VALUES (9, '写入')",
  ])
    await fails(t, 'query', { sql: bad });
  assert.equal(await ok(t, 'query', { sql: 'SELECT count(*) AS n FROM orders' }), 'n\n3\n');
  const wrong = { ...t, keys: { DB_PASSWORD: 'app' } };
  const why = await fails(wrong, 'query', { sql });
  assert.ok(!why.includes(KEYS.app as string), why);
  const at = Date.now();
  await call({ ...t, timeout: 3 }, 'query', { sql: slow });
  assert.ok(Date.now() - at < 15_000, 'stops when time is up');
}
const ROWS = `INSERT INTO orders VALUES (1, '第一,单'), (2, '有"引号"'), (3, '三')`;

describe('built-in: read-only database queries', { timeout: 180_000 }, () => {
  const pgBin = ['16', '17', '18', '15', '14'].map((v) => `/usr/lib/postgresql/${v}/bin`).find((d) => existsSync(d));
  it('PostgreSQL', { skip: pgBin ? false : 'PostgreSQL is not installed' }, async () => {
    const dir = lab.dir('pg-');
    const port = testPort();
    const data = join(dir, 'data');
    const env = { ...process.env, PGPASSWORD: KEYS.db, LC_ALL: 'C.UTF-8' };
    const pwfile = join(dir, 'pw');
    execFileSync('sh', ['-c', `printf %s "$PGPASSWORD" > ${pwfile}`], { env });
    const init = ['-D', data, '-U', 'app', '-A', 'scram-sha-256', `--pwfile=${pwfile}`, '-E', 'UTF8'];
    execFileSync(join(pgBin as string, 'initdb'), init, { env, stdio: 'ignore' });
    const p = spawn(join(pgBin as string, 'postgres'), ['-D', data, '-p', `${port}`, '-k', dir], { stdio: 'ignore' });
    try {
      await until(() => listening(port), 30_000, 'PostgreSQL is up');
      const ready = `CREATE TABLE orders (id int PRIMARY KEY, note text); ${ROWS}; COMMENT ON TABLE orders IS '订单表'; COMMENT ON COLUMN orders.note IS '备注'`;
      const psql = ['-h', '127.0.0.1', '-p', `${port}`, '-U', 'app', '-d', 'postgres', '-c', ready];
      await until(
        () => {
          try {
            return !!execFileSync(join(pgBin as string, 'psql'), psql, { env, stdio: 'pipe' });
          } catch {
            return false;
          }
        },
        20_000,
        'creates the table',
      );
      const t = tool({
        use: 'postgres',
        connect: { DB: `127.0.0.1:${port}` },
        env: { DB_NAME: 'postgres', DB_USER: 'app' },
        keys: { DB_PASSWORD: 'db' },
      });
      await readsOnly(t, 'SELECT pg_sleep(60)');
      assert.match(await ok(t, 'query', { sql: 'EXPLAIN SELECT * FROM orders' }), /Seq Scan/);
      assert.equal(
        await ok(t, 'query', { sql: "SELECT 12345678901234567890.10::numeric n, now()::date > '2020-01-01' d" }),
        'n,d\n12345678901234567890.10,t\n',
      );
      await fails(t, 'query', { sql: 'SET TRANSACTION READ WRITE; DELETE FROM orders' });
      await fails(t, 'query', { sql: "EXPLAIN ANALYZE INSERT INTO orders VALUES (9, '写入')" });
      await fails({ ...t, env: { ...t.env, DB_TLS: 'require' } }, 'query', { sql: 'SELECT 1' });
    } finally {
      p.kill('SIGQUIT');
    }
  });

  const mysqld = have('/usr/sbin/mariadbd', '/usr/sbin/mysqld');
  it('MySQL', { skip: mysqld ? false : 'MySQL is not installed' }, async () => {
    const dir = lab.dir('my-');
    const port = testPort();
    const data = join(dir, 'data');
    const maria = mysqld?.endsWith('mariadbd');
    if (maria) {
      const init = ['--no-defaults', `--datadir=${data}`, '--auth-root-authentication-method=normal'];
      execFileSync('mariadb-install-db', init, { stdio: 'ignore' });
    } else {
      mkdirSync(data);
      execFileSync(mysqld as string, ['--no-defaults', '--initialize-insecure', `--datadir=${data}`], {
        stdio: 'ignore',
      });
    }
    const sock = join(dir, 's');
    const at = [`--datadir=${data}`, `--socket=${sock}`, `--port=${port}`, `--pid-file=${dir}/pid`];
    const more = maria ? [] : ['--mysqlx=OFF'];
    const p = spawn(mysqld as string, ['--no-defaults', ...at, '--bind-address=127.0.0.1', ...more], {
      stdio: 'ignore',
    });
    try {
      await until(() => listening(port), 60_000, 'MySQL is up');
      const ready = `CREATE DATABASE shop CHARACTER SET utf8mb4; USE shop; CREATE TABLE orders (id int PRIMARY KEY, note text COMMENT '备注') COMMENT '订单表'; ${ROWS}; CREATE USER app@'%' IDENTIFIED BY '${KEYS.db}'; GRANT ALL ON shop.* TO app@'%'; CREATE USER app@localhost IDENTIFIED BY '${KEYS.db}'; GRANT ALL ON shop.* TO app@localhost`;
      const words = ['--no-defaults', `--socket=${sock}`, '-uroot', '--default-character-set=utf8mb4', '-e', ready];
      execFileSync(maria ? 'mariadb' : 'mysql', words, { stdio: 'pipe' });
      const t = tool({
        use: 'mysql',
        connect: { DB: `127.0.0.1:${port}` },
        // MySQL 8 takes passwords only over an encrypted connection by default, and makes a certificate for it.
        env: { DB_NAME: 'shop', DB_USER: 'app', ...(maria ? {} : { DB_TLS: 'require' }) },
        keys: { DB_PASSWORD: 'db' },
      });
      await readsOnly(t, 'SELECT SLEEP(60)');
    } finally {
      p.kill('SIGKILL');
    }
  });
});

/** A minimal MCP server, one JSON per line as the protocol says; the credential comes from an environment variable. */
const MCP = `import { createInterface } from 'node:readline';
const tools = [
  { name: 'search', description: '搜索工单\\n第二行', inputSchema: { type: 'object', required: ['q'], properties: {
    q: { type: 'string', description: '关键字' }, max: { type: 'integer' }, tags: { type: 'array' }, sort: { type: 'string', enum: ['new', 'old'] } } } },
  { name: 'remove', description: '删除工单', inputSchema: { type: 'object' } },
];
const answer = { initialize: (p) => ({ protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } }),
  'tools/list': () => ({ tools }),
  'tools/call': (p) => p.name === 'remove' ? { isError: true, content: [{ type: 'text', text: '不许删' }] }
    : { content: [{ type: 'text', text: JSON.stringify(p.arguments) + ' ' + process.env.DESK_KEY }, { type: 'image', data: '', mimeType: 'image/png' }] } };
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answer[m.method](m.params) }));
});
`;

describe('bridging an MCP service', { timeout: 60_000 }, () => {
  it('the service provides descriptions and parameters, and the declaration only lists what is open; the credential stays in its own process', async () => {
    const actions = { search: { access: 'read' }, remove: { access: 'write' } };
    const raw = { mcp: { command: ['node', 'server.mjs'] }, keys: { DESK_KEY: 'app' }, actions };
    const t = await runs.withUsage(tool(raw, { 'server.mjs': MCP }));
    assert.equal(t.actions.search?.description, '搜索工单 第二行');
    assert.deepEqual(t.actions.search?.input, {
      q: { type: 'string', description: '关键字' },
      max: { type: 'number', description: '', optional: true },
      tags: { type: 'json', description: '', optional: true },
      sort: { type: 'string', description: '', options: ['new', 'old'], optional: true },
    });
    assert.equal(await ok(t, 'search', { q: '退款', max: 3 }), '{"q":"退款","max":3} ***\n[image，未输出]\n');
    assert.match(await fails(t, 'remove'), /不许删/);
    const gone = tool({ ...raw, actions: { nope: { access: 'read' } } }, { 'server.mjs': MCP });
    await assert.rejects(runs.withUsage(gone), /没有提供 nope，可用：search、remove/);
  });
});

/** The samples given to users (docs/guides/tools.md), really run with test addresses. */
function sample(name: string, connect: Record<string, string>, extra: Record<string, string> = {}, env = {}): Tool {
  const dir = new URL(`../../docs/guides/tools/${name}/`, import.meta.url);
  const files = readdirSync(dir).map((path) => ({ path, content: readFileSync(new URL(path, dir), 'utf8') }));
  const t = parseTool(name, [...files, ...Object.entries(extra).map(([path, content]) => ({ path, content }))]);
  return { ...t, connect, env: { ...t.env, ...env } };
}

describe('the samples in the docs', { timeout: 60_000 }, () => {
  it('HTTP API: parameters are escaped, and the credential is in a header', async () => {
    KEYS['order-api'] = 'orderkey_123456';
    const own = sample('order-api', { API: api }, { 'ca.crt': ca }, { CURL_CA_BUNDLE: 'ca.crt' });
    // The mock service is on this machine, which skips the proxy by default; a real address does not need this.
    const t = { ...own, run: ['env', 'NO_PROXY=', 'no_proxy=', ...(own.run ?? [])] };
    replies['GET /orders'] = { id: 'A&1' };
    const args = (input: Record<string, string>) => ({ input, shown: input });
    const r = await runs.run(t, 'show', args({ id: 'A&1' }));
    assert.equal(r.text.trim(), '{"id":"A&1"}', r.text);
    assert.equal(asked.at(-1)?.auth, 'Bearer orderkey_123456');
    assert.ok(
      !(await runs.run(t, 'close', args({ id: '1', reason: '重复' }))).ok,
      'when the API fails, the tool fails too',
    );
    assert.equal(asked.at(-1)?.body, `id=1&reason=${encodeURIComponent('重复')}`);
  });

  it('MCP: the declaration is valid', () => {
    assert.deepEqual(Object.keys(sample('issues', {}).actions), ['search_tickets', 'add_comment']);
  });

  const sshd = have('/usr/sbin/sshd');
  it('SSH: runs only fixed commands, and the host key must match', {
    skip: sshd ? false : 'sshd is not installed',
  }, async () => {
    const dir = lab.dir('ssh-');
    const file = (n: string) => join(dir, n);
    for (const k of ['host', 'user', 'other']) {
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', file(k)]);
    }
    const port = testPort();
    // Does not really run anything: echoes the command it received.
    const config = [
      ...[`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${file('host')}`, `PidFile ${file('pid')}`],
      ...[`AuthorizedKeysFile ${file('user.pub')}`, 'StrictModes no', 'UsePAM no'],
      'ForceCommand echo "收到：$SSH_ORIGINAL_COMMAND"',
    ];
    writeFileSync(file('conf'), `${config.join('\n')}\n`);
    const p = spawn(sshd as string, ['-D', '-e', '-f', file('conf')], { stdio: 'ignore' });
    try {
      await until(() => listening(port), 10_000, 'sshd is up');
      KEYS['staging-ssh'] = readFileSync(file('user'), 'utf8');
      const known = (k: string) => `127.0.0.1 ${readFileSync(file(`${k}.pub`), 'utf8')}`;
      const at = (k: string) =>
        sample('restart', { HOST: `127.0.0.1:${port}` }, { known_hosts: known(k) }, { SSH_USER: userInfo().username });
      const input = { service: 'order-service' };
      const r = await runs.run(at('host'), 'restart', { input, shown: input });
      assert.equal(r.text, '收到：sudo systemctl restart order-service\n');
      const bad = await runs.run(at('other'), 'restart', { input, shown: input });
      assert.match(bad.text, /Host key verification failed/);
    } finally {
      p.kill();
    }
  });
});
