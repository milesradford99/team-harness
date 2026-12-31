// Acceptance (D-77): agents' model requests go only through the chosen network line. Claude Code and Pi are real; the
// VPN, ISP and model are mocks.
// - INV-16: in sandbox mode the process that sends model requests has no network card; with the line down it fails
//   instead of going another way; a changed exit disables it, and changing back recovers by itself;
// - requests made in tasks go out directly as usual, but cannot reach model providers;
// - in direct mode the user's own settings cannot override the proxy, and web access and other requests in commands do
//   not use the line; an agent that does not comply is stopped as soon as it answers.
// - the exit is checked only when there are tasks; starting, idling and opening the admin console never ask the model
//   (D-104).
//
// Needs Linux, bubblewrap, socat, ripgrep, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type LineSettings, readSettings, type Settings } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, keyAccount, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { bash, Lab, setupAccess, TURN_END, turn, writeSecrets } from '../support/lab.ts';
import { ISP, ISP_EXIT, MockLine, VPN_EXIT } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
let line: MockLine;
let trust: Record<string, string>;
const MODEL = { url: 'https://model.test', name: 'claude-sonnet-5-5', auth: 'x-api-key' } as const;
const { password, ...isp } = ISP;
const through = (o: Partial<LineSettings> = {}): LineSettings => ({
  ...{ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', ...o },
});

before(async () => {
  await lab.start('openssl', 'curl');
  // The process that sends requests can see the CA file and its own directory; under /run it would not show whether
  // /run is hidden.
  line = new MockLine(lab.dir('line-', { onDisk: true }));
  await line.start(lab.modelUrl);
  trust = { NODE_EXTRA_CA_CERTS: line.caFile };
  Object.assign(lab.scripts, {
    out: bash(
      `curl -s -m 10 ${lab.modelUrlInside}/from-task -o /dev/null -w '%{http_code}'; curl -s -m 10 https://model.test/x`,
    ),
  });
});
afterEach(async () => {
  await lab.killBrains();
  line.down = false;
  Object.assign(line.exits, { vpn: { ...VPN_EXIT }, isp: { ...ISP_EXIT } });
  for (const list of [line.vpn, line.isp, lab.mock.requests]) list.length = 0;
});
after(async () => {
  await line.stop();
  await lab.close();
});

/** Neither checking the exit nor retrying needs to wait. */
const SOON = { TH_LINE_CHECK_MS: '500', TH_RETRY_MS: '500,500', TH_LOOK_MS: '200' };

/**
 * The process without a network; bwrap's own command line contains its name too and does not count. Nor do those of
 * other test files running now, which trust another certificate.
 */
const sendersOf = () =>
  processesWith('line-child').filter((p) => {
    try {
      if (readFileSync(`/proc/${p}/cmdline`, 'utf8').startsWith('bwrap')) return false;
      return readFileSync(`/proc/${p}/environ`, 'utf8').includes(line.caFile);
    } catch {
      // Another test's, starting up or just exited.
      return false;
    }
  });

/** The line in sandbox mode supports only Linux (D-77). */

describe('the network line in sandbox mode', { timeout: 300_000 }, () => {
  const start = (o: LineSettings, env: Record<string, string> = {}, dataDir = lab.dir('d-')) => {
    writeSecrets(dataDir, { 'line-isp': password, model: 'thmodel_x' });
    setupAccess(dataDir, [], ['admin add terminal:alice', 'open terminal:main']);
    return lab.brain({
      dataDir,
      env: { ...trust, ...env },
      settings: { accounts: { model: keyAccount(MODEL.url) }, line: o },
    });
  };

  it('INV-16: model requests go through the VPN and the ISP, and the process that sends them has no network card; requests in tasks go directly as usual, but cannot reach model providers', async () => {
    const b = start(through(), {}, lab.dir('d-', { onDisk: true }));
    assert.match(await turn(b, '你好'), /收到「你好」/);
    assert.ok(line.isp.includes('model.test:443'), 'the model service sees the ISP');
    assert.deepEqual([...new Set(line.vpn)], [`${ISP.host}:${ISP.port}`], 'the VPN sees only the ISP');

    const [sender = 0, ...others] = sendersOf();
    assert.deepEqual(
      others.map((p) => readFileSync(`/proc/${p}/cmdline`, 'utf8')),
      [],
    );
    const cards = readFileSync(`/proc/${sender}/net/dev`, 'utf8').split('\n').slice(2).filter(Boolean);
    assert.deepEqual(
      cards.map((l) => l.split(':')[0]?.trim()),
      ['lo'],
      'no network card',
    );
    for (const dir of ['run', 'tmp'])
      assert.deepEqual(readdirSync(`/proc/${sender}/root/${dir}`), [], `cannot see /${dir}`);

    const said = await turn(b, 'SCRIPT:out');
    assert.match(said, /model\.test 属于模型服务商/);
    assert.ok(!line.vpn.some((h) => h !== `${ISP.host}:${ISP.port}`));

    const from = b.pid;
    b.kill('SIGKILL');
    await b.exited;
    await until(() => sendersOf().length === 0, 3000, `brain ${from} is gone, so this must exit too (INV-09)`);
  });

  it(`INV-16: with the line down it stops, says which hop failed and does not use this machine's network; after recovery it carries on by itself without "Retry"`, async () => {
    const dataDir = lab.dir('d-');
    writeSecrets(dataDir, { model: 'thmodel_x' });
    setupAccess(dataDir, [], ['admin add terminal:alice', 'open terminal:main']);
    // The model's address can be reached from this machine too: if the line were bypassed, the mock model would get a
    // request.
    const open = { proxy: line.proxy, exit: VPN_EXIT, check: 'http://trace.test/' };
    const b = lab.brain({ dataDir, settings: { line: open }, env: SOON });
    assert.match(await turn(b, '一'), /收到「一」/);
    const asked = lab.mock.requests.length;
    line.down = true;
    line.drop();
    b.send('二');
    await b.waitFor(/网络线路不通：VPN 代理 127\.0\.0\.1:\d+ 没有响应或已断开，恢复后自动继续/, 60_000);
    await b.waitFor(/网络线路连接失败，任务可能无法执行/, 20_000);
    assert.equal(lab.mock.requests.length, asked, 'nothing went directly from this machine');
    line.down = false;
    await b.waitFor(/中断的任务将自动继续：alice 1 个/, 20_000);
    await b.waitFor(/二」。这是我们的第 2 轮对话/, 60_000);
  });

  it('INV-16: a changed exit disables model requests and tells admins privately; changing back recovers by itself', async () => {
    const dataDir = lab.dir('d-');
    const b = start(through(), SOON, dataDir);
    assert.match(await turn(b, '一'), /收到「一」/);
    const asked = lab.mock.requests.length;
    line.exits.isp.ip = '203.0.113.99';
    b.send('二');
    await b.waitFor(/网络线路异常，已停用模型请求/, 20_000);
    await b.waitFor(/出口变为 203\.0\.113\.99（US），与确认过的 203\.0\.113\.30（US）不一致.*恢复后自动继续/, 60_000);
    assert.equal(lab.mock.requests.length, asked, 'nothing was sent after it was disabled');
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], trust);
    try {
      const home = await web.open('');
      assert.match(home.body, /<h1>机器人「第一个机器人」的模型请求已停用<\/h1>/, 'it cannot say everything is fine');
      assert.match(text(home.body), /待处理 .*网络线路异常：.*出口变为 203\.0\.113\.99.*查看线路/);
    } finally {
      await web.stop();
    }
    line.exits.isp.ip = ISP_EXIT.ip;
    await b.waitFor(/网络线路已恢复/, 20_000);
    await b.waitFor(/二」。这是我们的第 2 轮对话/, 60_000);
  });
});

describe('configuring the network line on the web page', { timeout: 300_000 }, () => {
  const form = {
    'isp-host': ISP.host,
    'isp-port': String(ISP.port),
    'isp-user': ISP.user,
    check: 'http://trace.test/',
  };
  const model = { with: 'other', ...{ url: MODEL.url, name: MODEL.name, auth: MODEL.auth }, key: 'thmodel_x' };
  const open = (dataDir: string, more: string[] = [], env = {}) =>
    WebClient.start(process.execPath, [...NODE_ARGS, CLI, ...more, '--data-dir', dataDir], { ...trust, ...env });

  it('can be done before the model: turned on after a test shows the exit, and saving the model verifies through the line; it can be turned off later, and the password never goes back to the page', async () => {
    const dataDir = lab.dir('web-');
    const web = await open(dataDir);
    try {
      const proxy = line.proxy.replace('http://', '');
      await web.open('guide/line');
      const wrong = await web.press('line-test', { ...form, proxy, 'isp-password': 'nope' });
      assert.match(text(wrong.body), /网络线路不通：ISP isp\.test:1080 账号或密码错误/);
      assert.match(wrong.body, /value="isp\.test"/, 'what was entered is still there');
      assert.ok(!wrong.body.includes('nope'));
      const good = await web.press('line-test', { ...form, proxy, 'isp-password': password });
      assert.match(text(good.body), /模型服务商看到的出口为 203\.0\.113\.30 （US）/);
      assert.ok(!good.body.includes(password));
      await web.press('line-on');
      assert.equal(web.at, 'guide/model');
      assert.equal(line.isp.filter((h) => h.startsWith('model.test')).length, 0);
      await web.press('model-save', model);
      assert.equal(
        web.at,
        'guide/feishu',
        'model.test does not resolve on this machine, so passing means the line was used',
      );
      assert.ok(line.isp.includes('model.test:443'));
      line.isp.length = 0;
      lab.mock.lists = { '/v1/models': [{ id: 'other-1' }] };
      assert.match(await web.part('models'), /<option value="other-1"/, 'listing models uses the line too');
      assert.ok(line.isp.includes('model.test:443'));
      line.down = true;
      assert.match(text(await web.part('models')), /无法读取模型列表：网络线路不通/);
      line.down = false;
      assert.deepEqual(readSettings(dataDir)?.line, through());
      assert.match(text((await web.open('guide/line')).body), /已启用，确认过的出口 203\.0\.113\.30/);
      await web.press('line-off');
      assert.equal(readSettings(dataDir)?.line, undefined);
      assert.match((await web.open('guide/line')).body, /value="isp\.test"/, 'no need to fill it in again next time');
    } finally {
      await web.stop();
    }
  });

  it('the self-check explains the state of the line; even after the exit changed, it does not ask the model through it', async () => {
    const dataDir = lab.dir('d-');
    writeSecrets(dataDir, { 'line-isp': password, model: 'thmodel_x' });
    configure(dataDir, { modelUrl: MODEL.url, line: through() });
    const doctor = () =>
      BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, 'doctor', '--data-dir', dataDir], trust);
    assert.match((await doctor()).stdout, /✓ 模型请求经网络线路发出，出口 203\.0\.113\.30（US）/);
    const asked = lab.mock.requests.length;
    line.exits.isp.region = 'SG';
    assert.match((await doctor()).stdout, /✗ 无法使用模型：网络线路不通：出口变为 203\.0\.113\.30（SG）/);
    assert.equal(lab.mock.requests.length, asked);
  });
});

describe('the network line in direct mode', { timeout: 300_000 }, () => {
  let env: Record<string, string>;
  let home: string;
  let claudeSettings: (o: object) => void;
  const piModels = (baseUrl: string) => ({
    providers: { mine: { baseUrl, api: 'anthropic-messages', apiKey: 'mine', models: [{ id: 'm' }] } },
  });

  before(() => {
    home = lab.dir('home-');
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(home, '.pi/agent'), { recursive: true });
    writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify(piModels('https://model.test')));
    const defaults = { defaultProvider: 'mine', defaultModel: 'm', httpProxy: 'http://127.0.0.1:9' };
    writeFileSync(join(home, '.pi/agent/settings.json'), JSON.stringify(defaults));
    claudeSettings = (o) => writeFileSync(join(home, '.claude/settings.json'), JSON.stringify(o));
    env = {
      ...{ ...trust, HOME: home, PATH: agentPath(lab), ANTHROPIC_API_KEY: 'mine' },
      ANTHROPIC_BASE_URL: 'https://model.test',
    };
  });

  const start = (o: Partial<Settings> = {}, more: Record<string, string> = {}) => {
    const dataDir = lab.dir('dm-');
    configure(dataDir, { modelUrl: '', direct: {}, line: through({ domains: ['model.test'] }), ...o });
    writeSecrets(dataDir, { 'line-isp': password });
    setupAccess(dataDir, [], ['admin add terminal:alice']);
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
    return lab.adopt(BrainProcess.launch(process.execPath, args, { ...env, ...more }));
  };

  for (const agent of ['claude-code', 'pi'] as const) {
    it(`${agent}: model requests use the line, requests in commands go directly, and the user's own proxy settings cannot override it`, async () => {
      claudeSettings({ env: { NO_PROXY: '*', no_proxy: '*', HTTPS_PROXY: 'http://127.0.0.1:9' } });
      const tool = agent === 'pi' ? 'bash' : 'Bash';
      const command = `curl -s -m 10 ${lab.modelUrlInside}/from-task -o /dev/null -w '%{http_code}'`;
      lab.scripts.direct = [{ tool, input: { command, description: 'x' } }, { text: 'OUT<<{{result}}>>' }];
      const b = start({ agent });
      await until(() => b.errors.includes('已启动'), 60_000, 'the service starts');
      assert.equal(line.isp.filter((h) => h === 'model.test:443').length, 0, 'does not ask the model at the start');
      assert.match(await turn(b, 'SCRIPT:direct'), /OUT<<\d{3}/);
      assert.ok(line.isp.includes('model.test:443'));
      assert.ok(
        lab.mock.requests.some((r) => r.path === '/from-task'),
        'the request from the command arrived',
      );
      assert.ok(!line.vpn.some((h) => h.startsWith('0.0.0.0')), 'but not through the line');
      assert.equal(b.errors.includes('已停止接收新任务'), false);
    });
  }

  for (const agent of ['claude-code', 'pi'] as const) {
    it(`${agent}: the model's address is not on the list and does not use the line: stopped as soon as it answers, without going on or accepting new tasks`, async () => {
      claudeSettings({});
      writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify(piModels(lab.modelUrlInside)));
      const tool = agent === 'pi' ? 'bash' : 'Bash';
      lab.scripts.long = [{ tool, input: { command: 'sleep 8', description: 'x' } }, { text: '做完了' }];
      const b = start({ agent }, { ANTHROPIC_BASE_URL: lab.modelUrlInside });
      try {
        const out = await turn(b, 'SCRIPT:long');
        assert.match(out, /智能体的模型请求没有经过网络线路，已停止接收新任务，请联系管理员/);
        await b.waitFor(/^\[私聊 alice\] .*没有经过网络线路，已停止接收新任务/m, 20_000);
        const asked = lab.mock.requests.length;
        assert.match(await turn(b, '再来'), /已停止接收新任务，请联系管理员/);
        assert.equal(lab.mock.requests.length, asked, 'not one more request was sent');
        assert.doesNotMatch(b.output, /做完了/);
      } finally {
        writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify(piModels('https://model.test')));
      }
    });
  }

  it("enabling it on the web page: really has the agent answer through the line; not enabled when the model's address is not on the list", async () => {
    claudeSettings({});
    const dataDir = lab.dir('dw-');
    const args = [...NODE_ARGS, CLI, '--direct', '--data-dir', dataDir];
    const web = await WebClient.start(process.execPath, args, env);
    const tried = { direct: '1', proxy: line.proxy, check: 'http://trace.test/', domains: 'model.test' };
    try {
      await web.open('guide/line?with=direct');
      await web.press('line-test', tried);
      await web.press('line-on');
      assert.equal(web.at, 'guide/model?with=direct');
      const saved = await web.press('direct-save', { agent: 'claude-code', dir: '' });
      assert.match(text(saved.body), /智能体验证通过/);
      assert.ok(line.vpn.includes('model.test:443'));
      assert.deepEqual(readSettings(dataDir)?.line?.exit, VPN_EXIT);

      await web.open('guide/line');
      await web.press('line-test', { ...tried, domains: 'other.test' });
      assert.match(text((await web.press('line-on')).body), /线路未启用：无法使用 claude/);
      assert.deepEqual(readSettings(dataDir)?.line?.domains, ['model.test'], 'the old one stays');
    } finally {
      await web.stop();
    }
  });

  it('settings changed halfway and model requests no longer use the line: once noticed, it stops accepting tasks and tells admins privately', async () => {
    claudeSettings({});
    const b = start();
    assert.match(await turn(b, '一'), /收到「一」/);
    claudeSettings({ env: { ANTHROPIC_BASE_URL: lab.modelUrlInside } });
    const from = b.output.length;
    b.send('二');
    await b.waitFor(TURN_END, 60_000, from);
    await b.waitFor(/没有经过网络线路，已停止接收新任务/, 20_000, from);
    const asked = lab.mock.requests.length;
    assert.match(await turn(b, '三'), /已停止接收新任务，请联系管理员/);
    assert.equal(lab.mock.requests.length, asked);
  });
});
