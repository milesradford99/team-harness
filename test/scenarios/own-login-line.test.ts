// Acceptance (D-77, D-78): with a network line on, a separate Claude sign-in uses only this line too. Claude Code is
// real; the VPN, ISP and sign-in service are mocks.
// - exchanging the code, looking up the account, renewing and signing out, on the web page and in the terminal alike;
//   another proxy in its own settings file cannot override it;
// - it fails when the line is down or the exit changed, and the code is never handed over through this machine's
//   network; after changing the line, earlier sign-in links are void.
//
// Needs Linux and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type LineSettings, readSettings } from '../../src/config/index.ts';
import { accountHome } from '../../src/executor/index.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { GOOD_CODE, MockClaudeLogin } from '../support/mock-claude-login.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab([], { inMemory: true });
const login = new MockClaudeLogin();
let line: MockLine;
let env: Record<string, string>;
/** The machine's own proxy: every request that skips the line ends up here. */
const elsewhere: string[] = [];
const other = createServer((c) => {
  c.on('error', () => {}).once('data', (d) => {
    elsewhere.push(/^\S+ (\S+)/.exec(d.toString('latin1'))?.[1] ?? '?');
    c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
});
const CLAUDE = /claude\.(ai|com)|anthropic\.com|model\.test/;
const leaked = () => elsewhere.filter((h) => CLAUDE.test(h));
const { password, ...isp } = ISP;

before(async () => {
  await lab.start('openssl');
  line = new MockLine(lab.dir('line-'));
  await line.start(lab.modelUrl, await login.start());
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  env = {
    HOME: lab.dir('home-'),
    PATH: '/usr/local/bin:/usr/bin:/bin',
    NODE_EXTRA_CA_CERTS: line.caFile,
    HTTPS_PROXY: `http://127.0.0.1:${(other.address() as AddressInfo).port}`,
  };
});
afterEach(async () => {
  await lab.killBrains();
  line.down = false;
  Object.assign(line.exits.isp, ISP_EXIT);
  for (const list of [line.vpn, line.isp, login.seen, elsewhere]) list.length = 0;
});
after(async () => {
  login.stop();
  other.close();
  await line.stop();
  await lab.close();
});

/**
 * Claude's domains are left out of the list on purpose; its own settings name another proxy, and the model address
 * points at the mock model.
 */
function dataDirFor(): string {
  const dataDir = lab.dir('d-');
  const through: LineSettings = {
    ...{ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
  };
  configure(dataDir, {
    modelUrl: '',
    accounts: { claude: { type: 'claude', name: 'Claude 账号' } },
    direct: { account: 'claude' },
    line: through,
  });
  writeSecrets(dataDir, { 'line-isp': password });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  mkdirSync(accountHome(dataDir, 'claude'), { mode: 0o700 });
  const away = { HTTPS_PROXY: env.HTTPS_PROXY, https_proxy: env.HTTPS_PROXY, NO_PROXY: '*', no_proxy: '*' };
  writeFileSync(
    join(accountHome(dataDir, 'claude'), 'settings.json'),
    JSON.stringify({ env: { ...away, ANTHROPIC_BASE_URL: 'https://model.test' } }),
  );
  return dataDir;
}
const credentials = (dataDir: string) => join(accountHome(dataDir, 'claude'), '.credentials.json');
const webFor = (dataDir: string) => WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
const linkOf = (body: string) => /data-copy="(https:[^"]+)"/.exec(body)?.[1];
const claude = (dataDir: string, ...args: string[]) =>
  BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir, 'claude', ...args], env);

describe('a separate Claude sign-in uses the network line', { timeout: 300_000 }, () => {
  it('web page: handing over the code, looking up the account, verifying and signing out all leave through the ISP; it reminds people that the browser needs the same exit', async () => {
    const dataDir = dataDirFor();
    const web = await webFor(dataDir);
    try {
      const page = await web.press('own-login');
      assert.match(text(page.body), /请使用出口同样为 203\.0\.113\.30 （US）的浏览器打开登录链接/);
      const done = await web.press('own-code', { code: GOOD_CODE });
      assert.match(text(done.body), /Claude 账号已登录，智能体验证通过/);
      assert.ok(login.seen.includes('platform.claude.com authorization_code'));
      for (const host of ['platform.claude.com:443', 'api.anthropic.com:443', 'model.test:443']) {
        assert.ok(line.isp.includes(host), `${host} sees the ISP`);
      }
      assert.deepEqual([...new Set(line.vpn)], [`${ISP.host}:${ISP.port}`], 'the VPN sees only the ISP');
      assert.match(text((await web.open('guide/model?with=direct')).body), /bot@example\.com[\s\S]*Max，登录有效期至/);
      line.isp.length = 0;
      assert.match(text(await web.part('models')), /当前模型： claude-/);
      assert.ok(line.isp.includes('api.anthropic.com:443'), `listing models goes through the ISP: ${line.isp}`);
      await web.press('own-logout');
      assert.ok(!existsSync(credentials(dataDir)));
      assert.deepEqual(leaked(), []);
    } finally {
      await web.stop();
    }
  });

  it('web page: the code is not handed over when the line is down or the exit changed, and the same link works after recovery; a changed line needs a new link', async () => {
    const dataDir = dataDirFor();
    const web = await webFor(dataDir);
    try {
      const link = linkOf((await web.press('own-login')).body);
      assert.ok(link);
      line.exits.isp.ip = '203.0.113.99';
      const moved = await web.press('own-code', { code: GOOD_CODE });
      assert.match(text(moved.body), /网络线路不通：出口变为 203\.0\.113\.99/);
      assert.equal(linkOf(moved.body), link);
      line.exits.isp.ip = ISP_EXIT.ip;
      line.down = true;
      const down = await web.press('own-code', { code: GOOD_CODE });
      assert.match(text(down.body), /网络线路不通/);
      line.down = false;
      assert.deepEqual([login.seen, leaked()], [[], []], 'the code was not handed over');

      const settings = readSettings(dataDir);
      configure(dataDir, {
        ...settings,
        modelUrl: '',
        line: { ...settings?.line, domains: ['x.test'] } as LineSettings,
      });
      const stale = await web.press('own-code', { code: GOOD_CODE });
      assert.match(text(stale.body), /登录链接已失效，已生成新的链接/);
      assert.notEqual(linkOf(stale.body), link);
      assert.deepEqual([login.seen, leaked()], [[], []]);
    } finally {
      await web.stop();
    }
  });

  it('terminal: signing in and asking both use the line, and nothing runs when it is down', async () => {
    const dataDir = dataDirFor();
    const args = [...NODE_ARGS, CLI, '--data-dir', dataDir, 'claude', 'auth', 'login', '--claudeai'];
    const b = lab.adopt(BrainProcess.launch(process.execPath, args, { ...env, BROWSER: '/usr/bin/true' }));
    await b.waitFor(/Paste code here/);
    b.send(GOOD_CODE);
    assert.equal(await b.exited, 0, b.errors);
    assert.ok(line.isp.includes('platform.claude.com:443'));
    assert.match((await claude(dataDir, 'auth', 'status', '--text')).stdout, /bot@example\.com/);
    assert.match((await claude(dataDir, '-p', '你好')).stdout, /收到「你好」/);
    assert.ok(line.isp.includes('model.test:443'));
    const own = await claude(dataDir, '--settings', '{}', '-p', '你好');
    assert.match(own.stderr, /启用网络线路时不能使用 --settings/);
    line.down = true;
    const asked = lab.mock.requests.length;
    const failed = await claude(dataDir, '-p', '你好');
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /网络线路不通/);
    assert.equal(lab.mock.requests.length, asked);
    assert.deepEqual(leaked(), []);
  });

  it("the sign-in expires during a task: it renews through the ISP; the task has the account's own tools", async () => {
    const dataDir = dataDirFor();
    const claudeAiOauth = {
      ...{ accessToken: 'sk-ant-oat01-old', refreshToken: 'sk-ant-ort01-old', expiresAt: Date.now() + 3600_000 },
      ...{ scopes: ['user:inference', 'user:profile', 'user:mcp_servers'], subscriptionType: 'max' },
    };
    const save = (o: object) =>
      writeFileSync(credentials(dataDir), JSON.stringify({ claudeAiOauth: o }), { mode: 0o600 });
    save(claudeAiOauth);
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
    const b = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    assert.match(await turn(b, '一'), /收到「一」/);
    assert.ok(
      login.seen.some((s) => s.includes('/v1/mcp_servers')),
      "the account's own tools are included by default (D-119)",
    );
    assert.ok(!login.seen.includes('platform.claude.com refresh_token'));
    save({ ...claudeAiOauth, expiresAt: Date.now() - 1000 });
    assert.match(await turn(b, '二'), /收到「二」/);
    assert.ok(login.seen.includes('platform.claude.com refresh_token'));
    assert.match(readFileSync(credentials(dataDir), 'utf8'), /sk-ant-oat01-refresh_token/);
    assert.ok(line.isp.includes('platform.claude.com:443'));
    assert.deepEqual(leaked(), []);
  });
});
