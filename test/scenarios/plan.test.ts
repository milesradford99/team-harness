// Acceptance (D-104): the quota of subscription plans. Claude Code and agy are real; the model, account service, VPN
// and ISP are mocks.
// - usage updates with tasks, shows at the bottom of the card and can be refreshed by hand without using model quota;
//   the overview and the account page show it too; with a line on, it goes only through the line (D-77);
// - when the quota runs out, the card says which account, which period and when it resets, and the task carries on by
//   itself then, even if the service restarted meanwhile;
// - the self-check blames the quota, not the network line, and leaves out the agent's own warnings; rate limiting of an
//   API key is not called a used-up plan.
//
// Needs Linux, git, openssl and the official program (test/support/agents.ts), and cannot run as root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { LineSettings, Settings } from '../../src/config/index.ts';
import { accountHome, LOGINS } from '../../src/executor/index.ts';
import { agentPath, antigravityPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, until } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { MockClaudeLogin } from '../support/mock-claude-login.ts';
import { GOOD_CODE, MockGoogle } from '../support/mock-google.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab([], { inMemory: true });
const login = new MockClaudeLogin();
const google = new MockGoogle();
const HOUR = 3600_000;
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
const leaked = () => elsewhere.filter((h) => /claude|anthropic|google|model\.test/.test(h));
const { password, ...isp } = ISP;

before(async () => {
  await lab.start('git', 'openssl');
  line = new MockLine(lab.dir('line-'));
  await google.start(lab.modelUrl);
  await line.start(lab.modelUrl, { ...google.hosts(), ...(await login.start()) });
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  env = {
    ...{ HOME: lab.dir('home-'), PATH: `${antigravityPath(lab)}:/usr/local/bin:/usr/bin:/bin` },
    ...{ NODE_EXTRA_CA_CERTS: line.caFile, SSL_CERT_FILE: line.caFile },
    HTTPS_PROXY: `http://127.0.0.1:${(other.address() as AddressInfo).port}`,
  };
});
afterEach(async () => {
  await lab.killBrains();
  lab.mock.plan = undefined;
  google.left = 0.41;
  for (const list of [line.vpn, line.isp, elsewhere, login.seen, google.seen]) list.length = 0;
});
after(async () => {
  login.stop();
  google.stop();
  other.close();
  await line.stop();
  await lab.close();
});

function dataDirFor(o: Partial<Settings>): string {
  const dataDir = lab.dir('p-');
  const through: LineSettings = {
    ...{ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
  };
  configure(dataDir, { modelUrl: '', line: through, ...o });
  writeSecrets(dataDir, { 'line-isp': password });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  return dataDir;
}

/** Places Claude's credentials as after a sign-in; the model address points at the mock model. */
function claude(): string {
  const dataDir = dataDirFor({
    accounts: { claude: { type: 'claude', name: 'Claude 账号' } },
    direct: { account: 'claude', model: 'claude-sonnet-5-5', accountTools: false },
  });
  const dir = accountHome(dataDir, 'claude');
  mkdirSync(dir, { mode: 0o700 });
  const claudeAiOauth = {
    ...{ accessToken: 'sk-ant-oat01-mock', refreshToken: 'sk-ant-ort01-mock', expiresAt: Date.now() + 8 * HOUR },
    ...{ scopes: ['user:inference', 'user:profile', 'user:mcp_servers'], subscriptionType: 'max' },
  };
  writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth }), { mode: 0o600 });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://model.test' } }));
  return dataDir;
}

const start = (dataDir: string) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
const webFor = (dataDir: string) => WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
const doctor = async (dataDir: string) =>
  (await BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, 'doctor', '--data-dir', dataDir], env)).stdout;
const asked = () => lab.mock.requests.filter((r) => r.raw?.includes('"tools":[{')).length;
const pageText = async (web: WebClient, path: string) => text((await web.open(path)).body);
/** Finishes the setup wizard, after which the admin console opens. */
async function ready(dataDir: string, agent: string, account: string): Promise<WebClient> {
  const web = await webFor(dataDir);
  assert.match(text((await web.press('direct-save', { agent, account })).body), /智能体验证通过/);
  await web.press('terminal');
  await web.press('skip', { step: 'harness' });
  await web.press('finish');
  return web;
}
/** The time on the card, in this machine's time zone; with the date when it is another day. */
const CLOCK = String.raw`(?:\d\d-\d\d )?\d\d:\d\d`;

describe('the quota of a subscription plan', { timeout: 300_000 }, () => {
  it('Claude account: usage updates with tasks, a manual refresh uses no model quota, and everything goes only through the line', async () => {
    const dataDir = claude();
    const web = await ready(dataDir, 'claude-code', 'claude');
    lab.mock.plan = { used: 0.83, resets: Date.now() + 2 * HOUR };
    const verified = lab.mock.requests.length;
    try {
      assert.match(await pageText(web, 'accounts/claude'), /套餐用量 .*暂无数据，运行任务或刷新后显示/);
      const b = start(dataDir);
      await until(() => b.errors.includes('已启动'), 60_000, 'the service starts');
      const checks = text(await web.part('checks'));
      assert.match(checks, /Claude Code \S+ .*已安装，模型 claude-sonnet-5-5.*不向模型提问/);
      assert.equal(
        lab.mock.requests.length,
        verified,
        'neither starting the service nor opening the status page asks the model',
      );
      assert.match(text((await web.press('models-ask')).body), /全部机器人的模型验证通过/);
      assert.ok(lab.mock.requests.length > verified, 'asks only after the click');

      login.seen.length = 0;
      const out = await turn(b, '你好');
      const card = new RegExp(`套餐额度：5 小时已用 83%，${CLOCK} 恢复；每周已用 40%，${CLOCK} 恢复`);
      assert.match(out, card, 'the current quota is at the bottom of the card');
      assert.ok(!login.seen.some((s) => s.includes('/v1/mcp_servers')), 'no account tools once turned off (D-119)');
      const claudePage = (await web.open('accounts/claude')).body;
      assert.match(text(claudePage), /5 小时 已用 83%，.*? 恢复 每周 已用 40%，/);
      assert.match(claudePage, /<b style="left:60(?:\.\d)?%"><\/b>/, 'the bar shows the current time mark');
      assert.match(claudePage, /当前刻度 60%（已过 3 小时 \/ 5 小时），超出平均用量/);
      assert.match(await pageText(web, 'accounts'), /5 小时 83% 每周 40%/);
      assert.match(await pageText(web, ''), /套餐用量 .*Claude 账号 5 小时 已用 83%/);

      const before = lab.mock.requests.length;
      for (const list of [line.isp, login.seen]) list.length = 0;
      assert.match(text((await web.press('plan-refresh', { plan: 'claude' })).body), /套餐用量已更新/);
      assert.match(await pageText(web, 'accounts/claude'), /5 小时 已用 59%.*每周 已用 38%.*Opus，每周 已用 12%/);
      assert.equal(lab.mock.requests.length, before, 'the model was not asked');
      assert.ok(line.isp.includes('api.anthropic.com:443'), `the refresh goes through the ISP: ${line.isp}`);
      const reports = login.seen.filter((s) => /\/api\/(eval|event_logging)/.test(s));
      assert.deepEqual(reports, [], 'telemetry stays off even after the main switch is released to look up usage');
      assert.deepEqual(leaked(), [], "no request used the machine's own proxy");

      line.down = true;
      const bad = text((await web.press('plan-refresh', { plan: 'claude' })).body);
      assert.match(bad, /未能读取套餐用量：网络线路不通/);
      assert.match(await pageText(web, 'accounts/claude'), /已用 59%/, 'keeps the old one when it cannot be read');
      assert.deepEqual(leaked(), []);
    } finally {
      line.down = false;
      await web.stop();
    }
  });

  it('Claude account: when the quota runs out, says which period and when it resets; the self-check does not blame the line or the model; after a restart it carries on at that time', async () => {
    const dataDir = claude();
    let b = start(dataDir);
    await turn(b, '先说一句');
    lab.mock.plan = { used: 1, resets: Date.now() + 25_000 };
    const spent = new RegExp(`Claude 账号的 5 小时额度已用完，${CLOCK} 恢复后自动继续`);
    b.send('看一下翻页');
    await b.waitFor(spent);
    assert.doesNotMatch(b.output, /模型服务繁忙|hit your/);

    const said = await doctor(dataDir);
    assert.match(said, new RegExp(`✗ Claude 账号的 5 小时额度已用完，${CLOCK} 恢复`));
    assert.doesNotMatch(said, /doesn't recognize|重新测试并启用/);

    // A restart before the reset: new tasks still get plain words and still carry on.
    b.kill('SIGTERM');
    await b.exited;
    b = start(dataDir);
    b.send('/thread other');
    b.send('另一件事');
    await b.waitFor(spent);
    lab.mock.plan = { used: 0.01, resets: Date.now() + 5 * HOUR };
    await b.waitFor(/收到「[\s\S]*看一下翻页/, 110_000);
    await b.waitFor(/收到「[\s\S]*另一件事/, 60_000);
    assert.match(b.output, /账号额度用完过，恢复后已自动继续/);
  });

  it('an API key is rate limited: no reset time, so it says the quota or the pace may be the reason and does not carry on by itself', async () => {
    const dataDir = lab.dir('k-');
    configure(dataDir, { modelUrl: lab.modelUrl, direct: { model: 'claude-sonnet-5-5' } });
    setupAccess(dataDir, [], ['admin add terminal:alice']);
    lab.scripts.busy = [{ fail: 429 }];
    const mine = { ...env, ANTHROPIC_API_KEY: 'mine', ANTHROPIC_BASE_URL: lab.modelUrl, NO_PROXY: '127.0.0.1' };
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
    const more = { ...mine, CLAUDE_CODE_MAX_RETRIES: '0', PATH: `${agentPath(lab)}:${env.PATH}` };
    const b = lab.adopt(BrainProcess.launch(process.execPath, args, more));
    const out = await turn(b, 'SCRIPT:busy 看一下');
    assert.match(out, /模型服务的额度已用完，或请求过于频繁，请稍后重试/);
    assert.doesNotMatch(out, /自动|套餐额度/);
  });

  it('Google account: usage updates with tasks and can be refreshed; when the quota runs out, says which group of models, which period and when it resets', async () => {
    const dataDir = dataDirFor({
      agent: 'antigravity',
      accounts: { antigravity: { type: 'antigravity', name: 'Google 账号' } },
      direct: { account: 'antigravity' },
    });
    const home = accountHome(dataDir, 'antigravity');
    const direct = { HTTPS_PROXY: line.proxy, SSL_CERT_FILE: line.caFile };
    const old = Object.fromEntries(['PATH', ...Object.keys(direct)].map((k) => [k, process.env[k]]));
    Object.assign(process.env, direct, { PATH: env.PATH });
    try {
      await (await LOGINS.antigravity.start({ home })).finish(GOOD_CODE);
    } finally {
      for (const [k, v] of Object.entries(old)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    const web = await ready(dataDir, 'antigravity', 'antigravity');
    try {
      const b = start(dataDir);
      const out = await turn(b, '你好');
      assert.match(out, /收到「你好」/);
      assert.doesNotMatch(out, /Limit|Quota/, 'the message that asks for the quota never appears in an answer');
      assert.match(out, new RegExp(`Gemini 模型额度：5 小时已用 59%，${CLOCK} 恢复；每周已用 38%`));
      assert.doesNotMatch(out, /Claude 和 GPT/, 'a group that was not used is not shown');
      const mine = /Gemini 模型，每周 已用 38%.*Gemini 模型，5 小时 已用 59%.*Claude 和 GPT 模型，每周 已用 0%/;
      assert.match(await pageText(web, 'accounts/antigravity'), mine);

      const before = asked();
      google.left = 0.2;
      assert.match(text((await web.press('plan-refresh', { plan: 'antigravity' })).body), /套餐用量已更新/);
      assert.match(await pageText(web, ''), /Gemini 模型，5 小时 已用 80%/);
      assert.equal(asked(), before, 'the model was not asked');

      google.left = 0;
      b.send('看一下翻页');
      await b.waitFor(new RegExp(`Google 账号的 Gemini 模型 5 小时额度已用完，${CLOCK} 恢复后自动继续`));
      assert.match(await doctor(dataDir), new RegExp(`✗ Google 账号的.*5 小时额度已用完，${CLOCK} 恢复`));
      assert.deepEqual(leaked(), [], "no request used the machine's own proxy");
    } finally {
      await web.stop();
    }
  });
});
