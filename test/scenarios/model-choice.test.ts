// Acceptance (D-80, D-77): both modes show the current model, let people choose and change it, and record which one
// each task used.
// Claude Code and Pi are real; the model, VPN and ISP are mocks.
// - direct mode asks the agent itself and sandbox mode asks the provider; before a change, the new model really answers
//   once, and the old one stays if that fails;
// - after a change, requests in tasks use it, and so does taking over; usage records the model per task, without adding
//   up twice within a thread;
// - with a network line on, listing and verifying both leave through the ISP; with the line down they fail instead of
//   using this machine's network.
//
// Needs Linux and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type LineSettings, readSettings, type Settings } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockClaudeLogin } from '../support/mock-claude-login.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const HERE = 'guide/model?with=direct';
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
/** The wizard's Feishu step connects to Feishu, which does not count. */
const leaked = () => elsewhere.filter((h) => !h.includes('feishu'));
const { password, ...isp } = ISP;

before(async () => {
  await lab.start('openssl');
  line = new MockLine(lab.dir('line-'));
  await line.start(lab.modelUrl, await login.start());
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  const home = lab.dir('home-');
  mkdirSync(join(home, '.claude'));
  // A model is chosen in the machine's own Claude Code settings.
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ model: 'haiku' }));
  mkdirSync(join(home, '.pi/agent'), { recursive: true });
  const models = [{ id: 'm' }, { id: 'm2', name: 'Second' }];
  const mine = { baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: 'mine', models };
  writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify({ providers: { mine } }));
  const defaults = { defaultProvider: 'mine', defaultModel: 'm' };
  writeFileSync(join(home, '.pi/agent/settings.json'), JSON.stringify(defaults));
  env = {
    HOME: home,
    PATH: agentPath(lab),
    ANTHROPIC_BASE_URL: lab.modelUrl,
    ANTHROPIC_API_KEY: 'mine',
  };
});
afterEach(async () => {
  await lab.killBrains();
  lab.mock.missing = undefined;
  line.down = false;
  for (const list of [line.vpn, line.isp, elsewhere]) list.length = 0;
});
after(async () => {
  login.stop();
  other.close();
  await line.stop();
  await lab.close();
});

function dataDirFor(o: Partial<Settings> = {}): string {
  const dataDir = lab.dir('m-');
  configure(dataDir, { modelUrl: '', direct: {}, ...o });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  return dataDir;
}
const open = (dataDir: string, more = {}) =>
  WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], { ...env, ...more });
const start = (dataDir: string) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
const chosen = (dataDir: string) => readSettings(dataDir)?.direct?.model;
/** The model named in the request sent for a given question. */
const askedWith = (words: string) =>
  JSON.parse(lab.mock.requests.findLast((r) => r.raw?.includes('"tools":[{') && r.raw.includes(words))?.raw ?? '{}')
    .model;

describe('choosing a model', { timeout: 300_000 }, () => {
  it("Claude Code: shows the model chosen in the machine's settings; after a change both tasks and taking over use the new one; one that does not exist or is mistyped is not saved", async () => {
    const dataDir = dataDirFor();
    const web = await open(dataDir);
    try {
      assert.doesNotMatch((await web.open(HERE)).body, /part\/models/, 'does not read them before verification');
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      assert.match((await web.open(HERE)).body, /part\/models/);
      const asked = lab.mock.requests.filter((r) => r.raw).length;
      const now = await web.part('models');
      assert.match(text(now), /当前模型： claude-haiku-[\w-]+ 未指定模型，使用智能体自身的设置/);
      for (const name of ['sonnet', 'opus', 'haiku']) assert.match(now, new RegExp(`<option value="${name}"`));
      assert.equal(lab.mock.requests.filter((r) => r.raw).length, asked, 'reading the list sends no model request');
      await web.press('terminal');
      await web.press('skip', { step: 'harness' });
      await web.press('finish');
      // After installation, change it on the bot's page and in the list; models are read only when the menu opens.
      await web.open(HERE);
      assert.equal(web.at, 'bots/first?run=direct');
      const own = text((await web.open('bots/first')).body);
      assert.match(own, /智能体 Claude Code .*账号 本机的登录 .*模型 默认模型/);
      const menu = await web.part('bot-models?bot=');
      assert.match(menu, /value="" disabled aria-current="true"><span>默认，使用智能体自身的设置<small>claude-haiku-/);

      const done = await web.press('bot-model', { bot: '', model: 'sonnet' });
      assert.match(text(done.body), /机器人「第一个机器人」的模型已更换为 sonnet，验证通过。服务启动后生效/);
      assert.equal(chosen(dataDir), 'sonnet');
      assert.match(await web.part('bot-models?bot='), /value="sonnet" disabled aria-current="true"/);

      lab.mock.missing = 'claude-none-9';
      const none = await web.press('bot-model', { bot: '', other: 'claude-none-9' });
      assert.match(text(none.body), /的模型未更换。.*claude-none-9/);
      const wrong = await web.press('bot-model', { bot: '', other: '--help' });
      assert.match(text(wrong.body), /模型名称（direct\.model）格式有误/);
      assert.equal(chosen(dataDir), 'sonnet');

      await web.press('bot-model', { bot: '', effort: 'high' });
      assert.deepEqual(
        readSettings(dataDir)?.direct,
        { model: 'sonnet', effort: 'high' },
        'only the clicked item changes',
      );
      await web.press('bot-model', { bot: '', effort: '' });
      assert.deepEqual(readSettings(dataDir)?.direct, { model: 'sonnet' });
    } finally {
      await web.stop();
    }
    const b = start(dataDir);
    b.send('/thread hand');
    await turn(b, '用哪个模型');
    assert.match(askedWith('用哪个模型'), /^claude-sonnet-/);
    await turn(b, '再说一句');
    const report = th(dataDir, ['usage']);
    // Two tasks in one session: each has its own cost, and the second does not include the first's.
    const spent = [...report.matchAll(/\| 100 \| 0 \| 0 \| 5 \| 0\.0% \| (\S+) USD \| (claude-sonnet-\S+) \|/g)];
    assert.equal(spent.length, 2, report);
    assert.ok(Number(spent[0]?.[1]) > 0);
    assert.equal(spent[0]?.[1], spent[1]?.[1]);
    assert.match(report, /按模型：\n {2}claude-sonnet-\S+：2 个任务/);
    const seen = await open(dataDir);
    try {
      const [last] = rows(dataDir, 'SELECT id FROM turns ORDER BY id DESC');
      assert.match(text((await seen.open(`turns/${last?.id}`)).body), /用量 模型 claude-sonnet-\S+ 模型请求 1 次/);
      assert.match(text((await seen.open('usage')).body), /按模型 模型 任务 .*? claude-sonnet-\S+ 2 200 /);
    } finally {
      await seen.stop();
    }
    const key = /^ {2}(\w+)/m.exec(th(dataDir, ['takeover']))?.[1] as string;
    const args = [...NODE_ARGS, CLI, 'takeover', key, '--data-dir', dataDir];
    const t = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    assert.match(await t.waitFor(/claude --resume .*/), /--model 'sonnet'/);
  });

  it('Pi: lists the models it is configured with and can change; changing the agent does not keep the old model', async () => {
    const dataDir = dataDirFor({ agent: 'pi' });
    const web = await open(dataDir);
    try {
      await web.press('direct-save', { agent: 'pi' });
      const now = await web.part('models');
      assert.match(text(now), /当前模型： mine\/m 未指定/);
      assert.match(text(now), /Second（mine\/m2）/);
      assert.match(text((await web.press('model-change', { model: 'mine/m2' })).body), /已更换为 mine\/m2/);
      assert.match(text(await web.part('models')), /当前模型： mine\/m2/);
      assert.match(text((await web.press('model-change', { other: 'nobody/x' })).body), /模型未更换/);
      assert.equal(chosen(dataDir), 'mine/m2');
      const b = start(dataDir);
      await turn(b, '用哪个模型呢');
      assert.equal(askedWith('用哪个模型呢'), 'm2');
      assert.match(th(dataDir, ['usage']), / mine\/m2 \| 一致/);
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      assert.equal(chosen(dataDir), undefined);
    } finally {
      await web.stop();
    }
  });

  it('sandbox mode: asks the provider for the list; saves nothing when it fails, and the key need not be entered again; after changing the model, checks for image support again', async () => {
    const dataDir = lab.dir('m-');
    const web = await open(dataDir);
    const config = () => readSettings(dataDir)?.model;
    const { mock } = lab;
    try {
      const model = { with: 'other', url: `${lab.modelUrl}/anthropic`, name: 'gone-1', auth: 'x-api-key' };
      mock.missing = 'gone-1';
      await web.open('guide/model');
      const bad = await web.press('model-save', { ...model, key: 'sk-typed' });
      assert.match(text(bad.body), /配置未保存。接口地址或模型名称有误。服务商返回：model: gone-1/);
      assert.ok(!bad.body.includes('sk-typed'));
      assert.match(bad.body, /placeholder="已填写，留空则不更换"/);
      assert.equal(config(), undefined);
      await web.press('model-save', { ...model, name: 'first-1' });
      assert.equal(config()?.name, 'first-1');
      assert.equal(mock.requests.at(-1)?.headers['x-api-key'], 'sk-typed');

      const none = await web.part('models');
      assert.match(text(none), /当前模型： first-1 模型名称 服务商未提供模型列表/);
      assert.doesNotMatch(none, /<select name="model"/);
      mock.lists = { '/models': [{ id: 'first-1' }, { id: 'second-2', display_name: 'Second' }] };
      assert.match(
        await web.part('models'),
        /<option value="second-2">Second（second-2）/,
        'a list at the parent address works too',
      );
      mock.lists = { '/anthropic/v1/models': [{ id: 'third-3' }] };
      const listed = await web.part('models');
      assert.match(
        listed,
        /<option value="first-1" selected.*<option value="third-3"/s,
        'the one in use is always included',
      );
      assert.doesNotMatch(listed, /使用智能体自身的设置/);

      const raw = () => mock.requests.filter((r) => r.raw).length;
      const before = raw();
      mock.listsByBearer = true;
      assert.match(
        await web.part('models'),
        /<option value="third-3"/,
        'a list that accepts only another authentication header can be read too',
      );
      mock.listsRefused = true;
      const refused = text(await web.part('models'));
      assert.match(refused, /当前模型： first-1 .*拒绝读取模型列表（模型服务返回 401）。任务运行正常时可以忽略/);
      assert.equal(raw(), before, 'opening the page does not ask the model to find out the reason');
      Object.assign(mock, { listsByBearer: false, listsRefused: false });

      const wrong = await web.press('model-change', { model: 'third-3', other: 'gone-1' });
      assert.match(text(wrong.body), /模型未更换。接口地址或模型名称有误/);
      assert.equal(config()?.name, 'first-1');
      mock.images = 'see';
      assert.match(text((await web.press('model-change', { model: 'third-3' })).body), /已更换为 third-3/);
      assert.deepEqual([config()?.name, config()?.images], ['third-3', true]);
      mock.key = 'sk-other';
      assert.match(
        text(await web.part('models')),
        /当前模型： third-3 模型名称 .*拒绝读取模型列表（模型服务返回 401）.*否则请检查 API Key/,
      );
      await web.press('model-save', { ...model, name: 'third-3' });
      assert.deepEqual(
        [config()?.name, config()?.images],
        ['third-3', true],
        'a failed verification does not affect what is in use',
      );
    } finally {
      Object.assign(mock, { listsByBearer: false, listsRefused: false, lists: {}, images: 'ignore', key: undefined });
      await web.stop();
    }
  });

  it('with a network line on: reading the list needs no network and verification leaves through the ISP; with the line down it fails and the old model stays', async () => {
    const through: LineSettings = {
      ...{ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
    };
    const dataDir = dataDirFor({ line: through });
    writeSecrets(dataDir, { 'line-isp': password });
    const web = await open(dataDir, {
      ANTHROPIC_BASE_URL: 'https://model.test',
      NODE_EXTRA_CA_CERTS: line.caFile,
      HTTPS_PROXY: `http://127.0.0.1:${(other.address() as AddressInfo).port}`,
    });
    try {
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      for (const list of [line.isp, elsewhere]) list.length = 0;
      assert.match(text(await web.part('models')), /当前模型： claude-haiku-/);
      assert.deepEqual(
        [line.isp, leaked()],
        [['trace.test:80'], []],
        'only checks the exit; the list comes with Claude Code and needs no network',
      );
      line.isp.length = 0;
      assert.match(text((await web.press('model-change', { model: 'sonnet' })).body), /已更换为 sonnet/);
      assert.ok(line.isp.includes('model.test:443'));
      assert.deepEqual(leaked(), [], "no request used the machine's own proxy");

      line.down = true;
      const asked = lab.mock.requests.length;
      assert.match(text(await web.part('models')), /无法读取模型列表：网络线路不通/);
      assert.match(text((await web.press('model-change', { model: 'opus' })).body), /模型未更换。.*网络线路不通/);
      assert.equal(chosen(dataDir), 'sonnet');
      assert.deepEqual([lab.mock.requests.length, leaked()], [asked, []]);
    } finally {
      await web.stop();
    }
  });
});
