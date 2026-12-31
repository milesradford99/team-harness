// Acceptance: a brain connected to Feishu installed as a systemd user service (D-63). When
// the brain is killed, the system cleans up the running sandbox too, and the brain comes back by itself and goes on
// answering (INV-09).
// It touches this account's real team-harness service, so it runs only on CI (and needs an ordinary user with loginctl
// enable-linger).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { BrainProcess, CLI, NODE_ARGS, until } from '../support/brain.ts';
import { bash, Lab } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { inThisNet } from '../support/same-net.ts';
import { text, WebClient } from '../support/web-client.ts';

const CHAT = 'oc_team';
const skip = !process.env.CI && '会动本账号真正的服务，只在 CI 上跑';
const lab = new Lab();
let feishu: MockFeishu;
let dataDir: string;

/**
 * systemd starts the service in the outer network, where the mock Feishu and model cannot be reached. The rest of the
 * service file stays as installed.
 */
const DROP_IN = join(homedir(), '.config/systemd/user/team-harness.service.d');
function startInThisNet() {
  const words = [process.execPath, ...NODE_ARGS, CLI, 'start', '--data-dir', dataDir].map((w) => `'${w}'`);
  const script = join(lab.dir('enter-'), 'start.sh');
  writeFileSync(script, inThisNet(words.join(' ')));
  mkdirSync(DROP_IN, { recursive: true });
  writeFileSync(join(DROP_IN, 'test.conf'), `[Service]\nExecStart=\nExecStart=/bin/sh ${script}\n`);
}

const run = (words: string[]) =>
  BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, ...words, '--data-dir', dataDir], {});
/** The pid of the brain in the service. */
function servicePid(): number {
  const uid = process.getuid?.();
  const env = { ...process.env, XDG_RUNTIME_DIR: `/run/user/${uid}` };
  const args = ['--user', 'show', '-p', 'MainPID', '--value', 'team-harness'];
  return Number(execFileSync('systemctl', args, { encoding: 'utf8', env }));
}
const sleeping = () => execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).includes('sleep 86.4242');
const ask = (text: string) => {
  const { message } = feishu.say({ chat: CHAT, user: 'ou_pm', text, mention: true });
  return message.thread_id as string;
};

describe('start at boot', { timeout: 300_000, skip }, () => {
  before(async () => {
    await lab.start('systemctl');
    lab.scripts.sleep = bash('sleep 86.4242');
    feishu = await MockFeishu.start();
    feishu.members.set(CHAT, [['ou_pm', 'pm-bob']]);
    dataDir = lab.dir('svc-');
    startInThisNet();
  });

  after(async () => {
    await run(['service', 'remove']);
    rmSync(DROP_IN, { recursive: true, force: true });
    feishu.close();
    await lab.close();
  });

  it('connecting Feishu on the web page installs the service automatically and the brain connects to Feishu; the self-check says the service is running', async () => {
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
    try {
      const model = { with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key', key: 'k' };
      await web.press('model-save', model);
      const wrong = await web.press('feishu-manual', { app: APP_ID, secret: 'wrong', domain: feishu.url });
      assert.match(text(wrong.body), /无法连接飞书/);
      await web.press('feishu-manual', { app: APP_ID, secret: APP_SECRET, domain: feishu.url });
      await web.press('feishu-me', { who: 'on_pm' });
      assert.equal(web.at, 'guide/start');
      const up = await web.moved('setting-up', 120_000);
      assert.match(text(up.body), /去飞书发第一条消息/);
    } finally {
      await web.stop();
    }
    assert.equal((await run(['open', `feishu:${CHAT}`])).status, 0);
    await until(() => feishu.connections === 1, 30_000, 'the brain in the service connects to Feishu');
    assert.match((await run(['doctor'])).stdout, /✓ 服务运行中/);
  });

  it('killing the brain halfway: no processes left in the sandbox, and the brain comes back by itself and can go on answering (INV-09)', async () => {
    ask('SCRIPT:sleep x');
    await until(sleeping, 60_000, 'the command in the sandbox is running');
    const connects = feishu.connects;
    process.kill(servicePid(), 'SIGKILL');
    await until(() => !sleeping(), 5000, 'processes in the sandbox are cleaned up');
    await until(() => feishu.connects > connects && feishu.connections === 1, 60_000, 'the brain comes up by itself');
    const topic = ask('还在吗');
    await until(() => /收到「.*还在吗/.test(feishu.botTexts(topic).join('\n')), 60_000, 'the answer after the restart');
  });

  it('stops after service remove, and does not start at boot any more', async () => {
    assert.match((await run(['service', 'remove'])).stdout, /服务已停止并移除/);
    await until(() => feishu.connections === 0, 10_000, 'the brain stops');
    assert.match((await run(['service'])).stdout, /尚未安装系统服务/);
  });
});
