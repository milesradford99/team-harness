// Acceptance (D-78): switching back and forth between sandbox and direct mode. The service, web page and Claude Code
// are real; the model and Feishu are mocks.
// - both sides keep their model, sign-in, line, credentials and connected systems; switching back needs no setup, and
//   the sandbox still cannot read credentials (INV-01);
// - unfinished tasks from before the switch do not carry on in direct mode when their requester is not on the list
//   (INV-12);
// - with a network line that is down, it does not switch and nothing changes.
//
// Needs Linux, git and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { fakeSystemd, servicePid, stopService } from '../support/fake-systemd.ts';
import { accessConfig, bash, Lab, rows, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockForge } from '../support/mock-forge.ts';
import { text, WebClient } from '../support/web-client.ts';

const FORGE_KEY = `thsecret_${randomBytes(16).toString('hex')}`;
const MODEL_KEY = `thmodel_${randomBytes(16).toString('hex')}`;
const TO_DIRECT = 'bots/first?run=direct';
const TO_SANDBOX = 'bots/first?run=sandbox';
/** Switches to the Claude Code signed in on this machine. */
const OWN = { bot: '', agent: 'claude-code', account: 'machine' };
const lab = new Lab();
let forge: MockForge;
let feishu: MockFeishu;
let units = '';
let env: Record<string, string> = {};

/** A data directory in sandbox mode, with a model key and a code platform connected. */
function sandboxed(o: Parameters<typeof configure>[1] = { modelUrl: lab.modelUrl }, keys = {}): string {
  const dataDir = lab.dir('ls-');
  configure(dataDir, o);
  writeSecrets(dataDir, { model: MODEL_KEY, gh: FORGE_KEY, harness: 'thharness_x', ...keys });
  const github = accessConfig(forge, { key: 'gh', resources: ['acme/order-service'] });
  setupAccess(dataDir, [github], ['admin add terminal:alice', 'open terminal:main']);
  return dataDir;
}
const open = (dataDir: string) => WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
const start = (dataDir: string, user: string) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', user];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
before(async () => {
  await lab.start('git', 'openssl');
  forge = new MockForge(lab.dir('forge-'), FORGE_KEY);
  await forge.start();
  feishu = await MockFeishu.start();
  units = lab.dir('units-');
  const { PATH, ...service } = fakeSystemd(units);
  env = {
    ...lab.trust(forge),
    ...service,
    HOME: lab.dir('home-'),
    PATH: `${join(units, 'bin')}:${agentPath(lab)}`,
    ANTHROPIC_BASE_URL: lab.modelUrl,
    ANTHROPIC_API_KEY: 'mine',
  };
  lab.scripts.slow = bash('sleep 299.7171');
});

after(async () => {
  if (units) await stopService(units);
  feishu?.close();
  await lab.close(forge);
});

const config = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
/** What switching must not touch: credentials and connected systems. */
const kept = (dataDir: string) => ({
  secrets: readFileSync(join(dataDir, 'secrets.json'), 'utf8'),
  systems: rows(dataDir, 'SELECT * FROM systems'),
});

describe('switching back and forth between sandbox and direct mode', { timeout: 300_000 }, () => {
  it('INV-01, INV-12: nothing is lost and nothing is entered again on the way back; unfinished tasks of people not authorized for direct mode are held, and back in the sandbox credentials still cannot be read', async () => {
    const dataDir = sandboxed();
    const b = start(dataDir, 'bob');
    b.send('SCRIPT:slow 等一下');
    await until(() => processesWith('sleep 299.7171').length > 0, 40_000, 'the task is running');
    b.kill('SIGTERM');
    await b.exited;

    const web = await open(dataDir);
    try {
      const model = { with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key', key: MODEL_KEY };
      assert.match(text((await web.press('model-save', model)).body), /验证通过/);
      await web.press('finish');
      const [before, was] = [config(dataDir), kept(dataDir)];
      const page = text((await web.open(TO_DIRECT)).body);
      assert.match(page, /配置和凭据都会保留[\s\S]*没有沙箱和审批[\s\S]*能够读取沙箱模式的数据/);
      assert.match(page, /其他成员将无法使用机器人/);
      const wrong = await web.press('bot-direct', { ...OWN, agent: 'pi', dir: '/no/such/dir' });
      assert.match(text(wrong.body), /配置未保存。工作目录 \/no\/such\/dir 不存在/);
      assert.equal(web.at, TO_DIRECT);
      assert.deepEqual(config(dataDir), before, 'nothing changes when it fails');
      const saved = await web.press('bot-direct', OWN);
      assert.match(text(saved.body), /已切换到直连模式。智能体验证通过。服务启动后生效/);
      assert.deepEqual(kept(dataDir), was);

      const asked = lab.mock.requests.length;
      const again = start(dataDir, 'bob');
      await until(
        () => again.output.includes('尚未获得授权'),
        30_000,
        'says it cannot be used until an admin authorizes it',
      );
      assert.equal(lab.mock.requests.length, asked, 'not handed to the agent');
      again.kill('SIGTERM');
      await again.exited;

      const back = await web.open(TO_SANDBOX);
      assert.match(text(back.body), /切换到沙箱模式[\s\S]*请核对权限/);
      const filled = { bot: '', account: 'model', name: 'claude-sonnet-5-5', agent: 'claude-code' };
      for (const v of ['model', 'claude-sonnet-5-5'])
        assert.ok(back.body.includes(`value="${v}"`), `the old ${v} is filled in`);
      const boxed = text((await web.press('bot-sandbox', filled)).body);
      assert.match(boxed, /已切换到沙箱模式。模型 claude-sonnet-5-5 验证通过，.*服务启动后生效/);
      assert.deepEqual([config(dataDir), kept(dataDir)], [{ ...before, agent: 'claude-code' }, was]);
      lab.scripts.steal = bash(`cat ${dataDir}/secrets.json || echo DENIED`);
      const c = start(dataDir, 'alice');
      const out = await turn(c, 'SCRIPT:steal 看看');
      assert.match(out, /DENIED/);
      assert.doesNotMatch(out, new RegExp(`${FORGE_KEY}|${MODEL_KEY}`));
      c.kill('SIGTERM');
      await c.exited;

      assert.match(text((await web.press('bot-direct', OWN)).body), /已切换到直连模式。/);
      assert.deepEqual(config(dataDir).direct, {});
    } finally {
      await web.stop();
    }
  });

  it('installed as a service: after switching and configuring, the new mode is in use without a restart', async () => {
    const dataDir = sandboxed(
      { modelUrl: lab.modelUrl, feishu: { appId: APP_ID, domain: feishu.url } },
      { feishu: APP_SECRET },
    );
    setupAccess(dataDir, [], ['admin add feishu:on_alice']);
    const install = [...NODE_ARGS, CLI, 'service', 'install', '--data-dir', dataDir];
    const installed = await BrainProcess.command(process.execPath, install, env);
    assert.equal(installed.status, 0, installed.stderr);
    await until(() => feishu.connections === 1, 30_000, 'the service connects to Feishu');
    const old = servicePid(units);
    const web = await open(dataDir);
    try {
      await web.press('finish');
      const saved = await web.press('bot-direct', OWN);
      assert.match(text(saved.body), /已切换到直连模式。智能体验证通过。更改已生效/);
      assert.equal(servicePid(units), old, 'the service did not restart');
      const bots = text((await web.open('bots')).body);
      assert.match(bots, /直连模式，近 30 天 .* Claude Code .*本机的登录/);
      assert.doesNotMatch(bots, /重启服务/);
    } finally {
      await web.stop();
    }
  });

  it('with a network line, says before switching that it will be used, and does not switch while it is down', async () => {
    const line = { proxy: 'http://127.0.0.1:9', exit: { ip: '203.0.113.9', region: 'US' } };
    const dataDir = sandboxed({ modelUrl: lab.modelUrl, line });
    const web = await open(dataDir);
    try {
      await web.press('finish');
      const before = config(dataDir);
      assert.match(text((await web.open(TO_DIRECT)).body), /网络线路 已启用，出口 203\.0\.113\.9/);
      assert.match(text((await web.press('bot-direct', OWN)).body), /配置未保存。.*网络线路/);
      assert.deepEqual(config(dataDir), before);
    } finally {
      await web.stop();
    }
  });
});
