// Acceptance: a wrong turn during the setup can always be undone, and the service in use is not affected (D-81).
// - verified before anything changes: switching the mode, app or line leaves the old one when verification fails;
// - the two checks do not wait for each other: when the exit of the line changed and the sign-in or key stopped working
//   at the same time, either can be fixed first;
// - after changing the Feishu app, admins and permissions stay (D-88); after moving to another company, admins are
//   chosen again on the page.
//
// Needs Linux and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Settings } from '../../src/config/index.ts';
import { accountHome } from '../../src/executor/index.ts';
import { agentPath } from '../support/agents.ts';
import { CLI, configure, NODE_ARGS, until } from '../support/brain.ts';
import { Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { MockClaudeLogin } from '../support/mock-claude-login.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));
const NEW_EXIT = '203.0.113.99';
const lab = new Lab([], { inMemory: true });
const login = new MockClaudeLogin();
const { password, ...isp } = ISP;
let line: MockLine;
let feishu: MockFeishu;
let web: WebClient | undefined;

before(async () => {
  await lab.start('openssl');
  line = new MockLine(lab.dir('l-'));
  await line.start(lab.modelUrl, await login.start());
  feishu = await MockFeishu.start();
});
afterEach(async () => {
  await web?.stop();
  web = undefined;
  Object.assign(line.exits.isp, ISP_EXIT);
  lab.mock.key = undefined;
});
after(async () => {
  feishu.close();
  login.stop();
  await line.stop();
  await lab.close();
});

const config = (dir: string): Settings => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
const feishuSecret = (dir: string) => JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).feishu;
const admins = (dir: string) =>
  rows(dir, "SELECT subject FROM relations WHERE relation = 'owner' AND object = 'set:all'").map((r) => r.subject);

/** A data directory already installed, with the model verified. */
function installed(
  o: Partial<Settings> & { modelUrl?: string },
  keys: Record<string, string>,
  commands: string[],
): string {
  const dir = lab.dir('r-');
  configure(dir, { modelUrl: lab.modelUrl, ...o });
  writeSecrets(dir, keys);
  setupAccess(dir, [], commands);
  const db = new DatabaseSync(join(dir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  return dir;
}

async function open(dir: string, env: Record<string, string>, more: string[] = []) {
  const args = [...NODE_ARGS, '--import', PRELOAD, CLI, ...more, '--data-dir', dir];
  web = await WebClient.start(process.execPath, args, { TH_TEST_FEISHU: feishu.url, ...env });
  const w = web;
  const press = async (action: string, f: Record<string, string> = {}) => text((await w.press(action, f)).body);
  const page = async (path: string) => text((await w.open(path)).body);
  return { w, press, page };
}

describe("a machine without the sandbox's dependencies", {
  timeout: 120_000,
}, () => {
  /** A machine without bwrap and socat. */
  const bare = () => {
    const bin = lab.dir('p-');
    for (const p of ['git', 'rg', 'sh', 'env', 'uname', 'cat', 'true']) {
      const from = ['/usr/bin', '/bin', '/usr/local/bin'].map((d) => join(d, p)).find((f) => existsSync(f));
      if (from) symlinkSync(from, join(bin, p));
    }
    const agents = agentPath(lab).split(':')[0];
    return {
      HOME: lab.dir('h-'),
      PATH: `${agents}:${bin}`,
      ANTHROPIC_BASE_URL: lab.modelUrl,
      ANTHROPIC_API_KEY: 'mine',
    };
  };

  it('direct mode is visible at the first step; after installing in direct mode, clicking the switch to sandbox mode and filling in a key does not switch and get stuck', async () => {
    const dir = lab.dir('r-');
    const { w, press, page } = await open(dir, bare());
    assert.match(await page(''), /缺少 bwrap、socat[\s\S]*不使用沙箱，改用直连模式/);
    await page('guide/model?with=direct');
    assert.equal(w.at, 'guide/model?with=direct');
    await press('direct-save', { agent: 'claude-code', account: 'machine' });
    await press('terminal');
    await press('finish');

    const was = config(dir);
    assert.match(await page('guide/model?with=anthropic'), /切换到沙箱模式[\s\S]*还不能运行沙箱/);
    const key = { bot: '', with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key', key: 'k' };
    assert.match(await press('bot-sandbox', key), /配置未保存。这台机器的沙箱环境检查未通过/);
    assert.deepEqual(config(dir), was, 'still direct mode');
    await page('guide/model?with=direct');
    assert.equal(w.at, 'bots/first?run=direct', 'not taken to the environment step');
  });
});

describe('the exit changed while the sign-in or key stopped working', {
  timeout: 180_000,
}, () => {
  const through = () => ({ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/' });
  const form = (direct: string) => ({
    ...{ direct, proxy: line.proxy, 'isp-host': isp.host, 'isp-port': String(isp.port), 'isp-user': isp.user },
    ...{ 'isp-password': '', check: 'http://trace.test/', domains: 'model.test' },
  });
  const env = () => ({ HOME: lab.dir('h-'), NODE_EXTRA_CA_CERTS: line.caFile });

  it('direct mode with a separate sign-in: the new exit can be turned on before signing in, and the sign-in then uses it', async () => {
    const dir = installed(
      {
        ...{
          modelUrl: '',
          accounts: { claude: { type: 'claude', name: 'Claude 账号' } },
          direct: { account: 'claude' },
        },
        line: { ...through(), domains: ['model.test'] },
      },
      { 'line-isp': password },
      ['admin add terminal:alice'],
    );
    mkdirSync(accountHome(dir, 'claude'), { mode: 0o700 });
    const own = { env: { ANTHROPIC_BASE_URL: 'https://model.test' } };
    writeFileSync(join(accountHome(dir, 'claude'), 'settings.json'), JSON.stringify(own));
    line.exits.isp.ip = NEW_EXIT;
    const { w, press, page } = await open(dir, env());
    await page('accounts/claude');
    assert.match(
      await press('account-login', { account: 'claude' }),
      /出口变为 203\.0\.113\.99[\s\S]*在“网络线路”中重新测试并启用/,
    );
    await page('guide/line');
    assert.match(await press('line-test', form('1')), /测试通过[\s\S]*203\.0\.113\.99/);
    assert.match(await press('line-on'), /网络线路已启用，出口 203\.0\.113\.99[\s\S]*请重新登录后再次验证/);
    assert.equal(config(dir).line?.exit.ip, NEW_EXIT);
    assert.equal(w.at, 'accounts/claude', 'taken straight to the sign-in page');
    assert.match(await press('account-login', { account: 'claude' }), /登录 Claude 账号[\s\S]*授权码/);
  });

  it('sandbox mode: the new exit can be turned on even though the old key no longer works, and the key changed afterwards; a wrong password or a dead line still prevents it', async () => {
    lab.mock.key = 'good';
    const model = { url: 'https://model.test', name: 'claude-sonnet-5-5', auth: 'x-api-key' } as const;
    const dir = installed({ modelUrl: model.url, line: through() }, { 'line-isp': password, model: 'revoked' }, [
      'admin add terminal:alice',
    ]);
    line.exits.isp.ip = NEW_EXIT;
    const { press, page } = await open(dir, env());
    await page('guide/line');
    await press('line-test', form(''));
    line.down = true;
    line.drop();
    assert.match(await press('line-on'), /线路未启用[\s\S]*网络线路不通/);
    assert.equal(config(dir).line?.exit.ip, ISP_EXIT.ip);
    line.down = false;
    assert.match(await press('line-on'), /网络线路已启用[\s\S]*请更换 API Key 或模型后再次验证/);
    await page('guide/model');
    const save = await press('model-save', { account: 'model', name: model.name, key: 'good' });
    assert.match(save, /验证通过/);
    assert.equal(config(dir).line?.exit.ip, NEW_EXIT);
  });
});

describe('changing the Feishu app', { timeout: 120_000 }, () => {
  const OLD = 'cli_00000000000000aa';
  const commands = ['admin add feishu:on_old', 'open feishu:oc_g1', 'grant feishu:on_dev member role:dev'];
  const make = (appId = APP_ID, secret = APP_SECRET) =>
    installed({ feishu: { appId, domain: feishu.url } }, { model: 'k', feishu: secret }, commands);

  it('opening the change and deciding against it: no "Skip" that would disconnect Feishu, and the old app stays after cancelling', async () => {
    const dir = make();
    const was = config(dir);
    const { press, page } = await open(dir, {});
    const change = await page('guide/feishu?with=new');
    assert.match(change, /管理员和成员授权保持不变[\s\S]*取消，继续使用现有应用/);
    assert.doesNotMatch(change, /跳过/);
    assert.match(await press('terminal'), /飞书正在使用中，跳过会使机器人停止响应/);
    await press('feishu-cancel');
    assert.deepEqual(config(dir), was);
    assert.deepEqual(admins(dir), ['user:feishu:on_old']);
  });

  it('a wrong Secret typed in: not saved, and the old app keeps working', async () => {
    const dir = make();
    const [was, secret] = [config(dir), feishuSecret(dir)];
    const { press, page } = await open(dir, {});
    await page('guide/feishu?with=manual');
    assert.match(await press('feishu-manual', { app: OLD, secret: 'typo', domain: feishu.url }), /配置未保存/);
    assert.deepEqual([config(dir), feishuSecret(dir)], [was, secret]);
    assert.deepEqual(admins(dir), ['user:feishu:on_old']);
  });

  it('INV-12: after the change, admins and permissions stay, and whoever confirmed by scanning does not become an admin; for another company they are chosen again here', async () => {
    const dir = make(OLD, 'old-secret');
    const { w, page } = await open(dir, {});
    await page('guide/feishu?with=new');
    await until(() => feishu.apiCalls.includes('POST /oauth/v1/app/registration'), 5000, 'asks Feishu for a link');
    feishu.admin.confirmedBy = 'ou_new';
    const ready = text((await w.moved('feishu-link')).body);
    feishu.admin.confirmedBy = undefined;
    assert.match(ready, /已更换飞书应用。\s*管理员和成员授权保持不变/);
    assert.equal(config(dir).feishu?.appId, APP_ID);
    assert.deepEqual(admins(dir), ['user:feishu:on_old']);
    const left = rows(dir, "SELECT subject FROM relations WHERE subject LIKE '%feishu:%'").map((r) => r.subject);
    assert.deepEqual(left.sort(), ['group:feishu:oc_g1', 'user:feishu:on_dev', 'user:feishu:on_old']);
    assert.match(await page('guide/feishu?with=me'), /指定首位管理员/);
  });
});
