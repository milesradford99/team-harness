// Acceptance (D-92): Antigravity with a Google account signed in separately, independent of the one on the machine. The
// official program agy is real; Google and the model are mocks.
// - signing in on the web page: gives the official link; a wrong code gets a new link and is not put back on the page;
//   afterwards the account shows, the model can change, and it can sign out;
// - tasks use this sign-in and the chosen model, without the machine's API key or address; after it is revoked, the
//   message says the sign-in is the problem;
// - several accounts can sign in, each in its own directory;
// - with a network line on, signing in, looking up the account, listing models and tasks all go through it, with not
//   one request on the machine's own network (D-77); with the line down it says so, not that the login is the problem.
//
// Needs Linux, git, openssl and the official program (test/support/agents.ts), and cannot run as root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, describe, it } from 'node:test';
import type { LineSettings } from '../../src/config/index.ts';
import { accountHome, LOGINS } from '../../src/executor/index.ts';
import { antigravityPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { GOOD_CODE, MockGoogle, SECOND_CODE } from '../support/mock-google.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const ACCOUNT = 'antigravity';
const lab = new Lab([], { inMemory: true });
const google = new MockGoogle();
let line: MockLine;
let env: Record<string, string>;
/** The machine's own proxy: with the line on, requests that skip it end up here. */
const elsewhere: string[] = [];
const other = createServer((c) => {
  c.on('error', () => {}).once('data', (d) => {
    elsewhere.push(/^\S+ (\S+)/.exec(d.toString('latin1'))?.[1] ?? '?');
    c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
});

before(async () => {
  await lab.start('git', 'openssl');
  await google.start(lab.modelUrl);
  line = new MockLine(lab.dir('line-'));
  await line.start(lab.modelUrl, google.hosts());
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  // The machine's own one uses an API key with an address elsewhere.
  const home = lab.dir('home-');
  mkdirSync(join(home, '.gemini/antigravity-cli'), { recursive: true });
  writeFileSync(join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  env = {
    ...{ HOME: home, PATH: `${antigravityPath(lab)}:/usr/local/bin:/usr/bin:/bin` },
    ...{ NODE_EXTRA_CA_CERTS: line.caFile, SSL_CERT_FILE: line.caFile },
    ...{ HTTPS_PROXY: line.proxy, NO_PROXY: '127.0.0.1' },
    ...{ GEMINI_API_KEY: 'machine-key', GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:9' },
  };
});
afterEach(async () => {
  await lab.killBrains();
  google.revoked = false;
  google.validationRequired = false;
  line.down = false;
  for (const list of [google.seen, line.vpn, line.isp, elsewhere]) list.length = 0;
});
after(async () => {
  google.stop();
  other.close();
  await line.stop();
  await lab.close();
});

const webFor = (dataDir: string, more = {}, args: string[] = []) =>
  WebClient.start(process.execPath, [...NODE_ARGS, CLI, ...args, '--data-dir', dataDir], { ...env, ...more });
const linkOf = (body: string) => /data-copy="(https:\/\/accounts\.google\.com\/[^"]+)"/.exec(body)?.[1];
const start = (dataDir: string, more = {}) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, { ...env, ...more }));
};
const doctor = (dataDir: string) =>
  BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, 'doctor', '--data-dir', dataDir], env);
const asked = () => lab.mock.requests.findLast((r) => r.raw?.includes('"tools":[{'));
const token = (dataDir: string, id: string) =>
  join(accountHome(dataDir, id), 'antigravity-cli/antigravity-oauth-token');

/** A configured data directory; signing in goes through the official program, with the same code as the web page. */
async function dataDirFor(o: { model?: string; line?: LineSettings } = {}): Promise<string> {
  const dataDir = lab.dir('gl-');
  configure(dataDir, {
    ...{ modelUrl: '', agent: 'antigravity' },
    accounts: { [ACCOUNT]: { type: 'antigravity', name: 'Google 账号' } },
    direct: { account: ACCOUNT, ...(o.model ? { model: o.model } : {}) },
    ...(o.line ? { line: o.line } : {}),
  });
  writeSecrets(dataDir, { 'line-isp': ISP.password });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  return dataDir;
}

describe('a Google account signed in separately', { timeout: 600_000 }, () => {
  it('web page: gives the sign-in link, and a new one after a wrong code; passes verification after signing in, can change models and sign out', async () => {
    const dataDir = join(lab.dir('new-'), 'fresh');
    const web = await webFor(dataDir, {}, ['--direct', '--agent', 'antigravity']);
    try {
      const choose = await web.open('guide/model?with=direct&agent=antigravity');
      assert.match(text(choose.body), /Google 账号[\s\S]*不得多人共用/);
      const page = await web.press('direct-save', { agent: 'antigravity', account: 'new', dir: '' });
      assert.match(text(page.body), /登录 Google 账号[\s\S]*授权码/);
      const first = linkOf(page.body);
      assert.ok(first, 'there is an official sign-in link');

      const wrong = await web.press('own-code', { code: 'wrong-code' });
      assert.match(text(wrong.body), /登录未成功，已生成新的链接[\s\S]*Antigravity 返回：.*invalid_grant/);
      assert.notEqual(linkOf(wrong.body), first);
      assert.doesNotMatch(wrong.body, /wrong-code/, 'the code is not put back on the page');
      const done = await web.press('own-code', { code: GOOD_CODE });
      assert.match(text(done.body), /Google 账号已登录，智能体验证通过/);
      assert.ok(existsSync(token(dataDir, ACCOUNT)), "the credentials are in this account's own directory");
      const now = text((await web.open('guide/model')).body);
      assert.match(now, /bot@example\.com[\s\S]*Google AI Pro/);

      assert.match(text(await web.part('models')), /当前模型： gemini-x-high[\s\S]*Gemini Y \(Low\)/);
      assert.match(text((await web.press('model-change', { model: 'gemini-y-low' })).body), /已更换为 gemini-y-low/);
      assert.match(asked()?.raw ?? '', /"model":"gemini-y-low"/);
      const missing = await web.press('model-change', { model: 'no-such-model' });
      assert.match(text(missing.body), /模型未更换。[\s\S]*没有模型 no-such-model/);
      assert.match(text((await web.press('own-logout')).body), /已退出 Google 账号[\s\S]*尚未登录/);
      assert.ok(!existsSync(token(dataDir, ACCOUNT)));
    } finally {
      await web.stop();
    }
    assert.match((await doctor(dataDir)).stdout, /✗ 尚未登录 Google 账号/);
  });

  it('signing in to another account: each has its own directory, and signing out of one does not affect the other', async () => {
    const dataDir = await dataDirFor();
    await login(dataDir, { proxy: line.proxy });
    const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
    db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
    db.close();
    const web = await webFor(dataDir);
    try {
      await web.press('account-login-add', { type: 'antigravity', title: '第二个' });
      const more = await web.press('account-code', { code: SECOND_CODE });
      assert.match(text(more.body), /账号已添加/);
      const id = web.at.split('/').at(-1) as string;
      assert.match(id, /^antigravity-/);
      assert.match(text(await web.part(`account-login?account=${id}`)), /second@example\.com/);
      assert.match(text(await web.part(`account-login?account=${ACCOUNT}`)), /bot@example\.com/);
      assert.match(text((await web.press('account-logout', { account: id })).body), /已退出登录/);
      assert.ok(!existsSync(token(dataDir, id)) && existsSync(token(dataDir, ACCOUNT)), 'only this one signed out');
    } finally {
      await web.stop();
    }
  });

  it("tasks use this sign-in and the chosen model, not the machine's key or address; after it is revoked, the reason is clear", async () => {
    const dataDir = await dataDirFor({ model: 'gemini-y-low' });
    await login(dataDir, { proxy: line.proxy });
    const b = start(dataDir);
    assert.match(await turn(b, '你好'), /第 1 轮对话/);
    assert.equal(asked()?.headers.authorization, 'Bearer ya29.mock');
    assert.equal(asked()?.headers['x-goog-api-key'], '');
    assert.match(asked()?.raw ?? '', /"model":"gemini-y-low"/);
    assert.match(await turn(b, '还记得吗'), /第 2 轮对话/);
    const { stdout } = await doctor(dataDir);
    assert.match(
      stdout,
      /✓ 已登录 Google 账号 bot@example\.com[\s\S]*✓ Antigravity 1\.\S+ 验证通过，模型 gemini-y-low/,
    );
    google.revoked = true;
    assert.match(await turn(b, '再来'), /智能体的登录或 API Key 已失效，请联系管理员检查/);
  });

  it("with the network line on, signing in, looking up the account, listing models and tasks all leave through the ISP, none on the machine's own network", async () => {
    const { password: _, ...isp } = ISP;
    // Google's domains are left out of the list on purpose.
    const through: LineSettings = {
      ...{ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
    };
    const dataDir = await dataDirFor({ line: through });
    const away = { HTTPS_PROXY: `http://127.0.0.1:${(other.address() as AddressInfo).port}` };
    const web = await webFor(dataDir, away);
    try {
      assert.match(text((await web.press('own-login')).body), /203\.0\.113\.30 （US）[\s\S]*Google 会看到浏览器/);
      const done = await web.press('own-code', { code: GOOD_CODE });
      assert.match(text(done.body), /Google 账号已登录，智能体验证通过/);
      assert.match(text(await web.part('models')), /当前模型： gemini-x-high/);
    } finally {
      await web.stop();
    }
    assert.ok(google.seen.includes('oauth2.googleapis.com authorization_code'));
    line.isp.length = 0;
    const b = start(dataDir, { ...away, TH_LINE_CHECK_MS: '500', TH_RETRY_MS: '500,500', TH_LOOK_MS: '200' });
    assert.match(await turn(b, '你好'), /第 1 轮对话/);
    assert.ok(
      line.isp.some((h) => /cloudcode-pa\.googleapis\.com:443/.test(h)),
      `went through the ISP: ${line.isp}`,
    );
    assert.deepEqual([...new Set(line.vpn)], [`${ISP.host}:${ISP.port}`], 'the VPN only sees the ISP');
    const leaked = elsewhere.filter((h) => /google|antigravity/.test(h));
    assert.deepEqual(leaked, []);

    // agy itself says it is not signed in when it cannot reach Google.
    line.down = true;
    line.drop();
    b.send('再来');
    await b.waitFor(/网络线路不通：.*恢复后自动继续/, 60_000);
    const { stdout } = await doctor(dataDir);
    assert.match(stdout, /✗ 网络线路不通/);
    assert.doesNotMatch(`${stdout}${b.output}`, /尚未登录|登录或 API Key 已失效|登录已到期/);
    const page = await webFor(dataDir, away);
    try {
      const state = text(await page.part(`account-state?account=${ACCOUNT}`));
      assert.match(state, /未能读取.*网络线路不通/);
      const row = text(await page.part(`account-login?account=${ACCOUNT}`));
      assert.match(row, /网络线路不通/);
      assert.doesNotMatch(row, /登录/, 'signing in again would not help');
    } finally {
      await page.stop();
    }
    line.down = false;
    await b.waitFor(/再来」/, 60_000);

    // Switching a sandboxed bot with the network line turned off to direct Antigravity: defaults to using the line and
    // passes; leaving the line off explains why.
    const BOX = 'cli_00000000000000b2';
    const swDir = lab.dir('gl-switch-');
    configure(swDir, {
      modelUrl: lab.modelUrl,
      agent: 'antigravity',
      direct: { account: ACCOUNT },
      accounts: {
        model: { type: 'key', name: '模拟服务', url: lab.modelUrl, auth: 'x-api-key' },
        [ACCOUNT]: { type: 'antigravity', name: 'Google 账号' },
      },
      feishu: { appId: 'cli_a1b2c3d4e5f60718', domain: 'http://127.0.0.1:9' },
      bots: [
        {
          name: '沙箱',
          feishu: { appId: BOX, domain: 'http://127.0.0.1:9' },
          model: { account: 'model', name: 'claude-sonnet-5-5' },
          useLine: false,
        },
      ],
      line: through,
    });
    writeSecrets(swDir, { model: 'sk-mock', 'line-isp': ISP.password });
    setupAccess(swDir, [], ['admin add terminal:alice']);
    await login(swDir, { proxy: line.proxy });
    const swDb = new DatabaseSync(join(swDir, 'brain.db'), { timeout: 5000 });
    swDb.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    swDb.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
    swDb.close();
    const swWeb = await webFor(swDir, away);
    try {
      const form = await swWeb.open(`bots/${BOX}?run=direct&agent=antigravity`);
      assert.match(form.body, /name="useLine" value="1" checked/, 'defaults to using the line for a Google account');

      const off = await swWeb.press('bot-direct', { bot: BOX, agent: 'antigravity', account: ACCOUNT, line_set: '1' });
      assert.match(text(off.body), /配置未保存。无法使用 agy：[\s\S]*未开启网络线路/);

      // Google requires first-time browser verification that agy acp cannot trigger: says so instead of telling people
      // to sign in again.
      google.validationRequired = true;
      const need = await swWeb.press('bot-direct', {
        ...{ bot: BOX, agent: 'antigravity', account: ACCOUNT, line_set: '1', useLine: '1' },
      });
      assert.match(
        text(need.body),
        /配置未保存。这个 Google 账号需要完成验证后，Antigravity 才能使用。请在外部的 Antigravity 客户端/,
      );
      assert.doesNotMatch(text(need.body), /在“模型账号”中重新登录/);
      google.validationRequired = false;

      const on = await swWeb.press('bot-direct', {
        ...{ bot: BOX, agent: 'antigravity', account: ACCOUNT, line_set: '1', useLine: '1' },
      });
      assert.match(text(on.body), /已切换到直连模式。智能体验证通过/);
      const bot = () => JSON.parse(readFileSync(join(swDir, 'config.json'), 'utf8')).bots[0];
      assert.equal(bot().useLine, undefined, 'network line is now enabled for this bot');
      assert.equal(bot().agent, 'antigravity');
      assert.equal(bot().direct?.account, ACCOUNT);

      const back = await swWeb.press('bot-sandbox', {
        ...{ bot: BOX, account: 'model', name: 'claude-sonnet-5-5', agent: 'claude-code', line_set: '1' },
      });
      assert.match(text(back.body), /已切换到沙箱模式/);
      assert.equal(bot().useLine, false);
    } finally {
      await swWeb.stop();
    }
  });
});

/** Signs in with the official program directly, without the web page. */
async function login(dataDir: string, o: { proxy: string }) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const home = accountHome(dataDir, ACCOUNT);
    await (await LOGINS.antigravity.start({ home, ...o })).finish(GOOD_CODE);
    assert.equal(JSON.parse(readFileSync(join(home, 'account.json'), 'utf8')).email, 'bot@example.com');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
