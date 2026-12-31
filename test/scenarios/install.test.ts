// Acceptance: install the package in a clean directory, configure it step by step on the web page that opens, and get
// the first answer; a changed key needs no restart.
// Needs Linux, bubblewrap, socat, ripgrep, git and openssl, and cannot run as root. No network; dependencies are linked
// from the repository (support/package.ts).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { BrainProcess, processesWith, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, turn } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { installPackage } from '../support/package.ts';
import { text, WebClient } from '../support/web-client.ts';

const KEY = `thmodel_${randomBytes(16).toString('hex')}`;
const TOKEN = `thsecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab();
let forge: MockForge;
let bin: string;
let dataDir: string;
let harness: string;
let env: Record<string, string>;

/** Runs the installed command; input is one answer per line. */
function run(words: string[], input: string[] = []) {
  return BrainProcess.command(bin, [...words, '--data-dir', dataDir], env, input.map((l) => `${l}\n`).join(''));
}

before(async () => {
  await lab.start('git', 'openssl', 'npm');
  lab.mock.key = KEY;
  forge = new MockForge(lab.dir('forge-'), TOKEN);
  await forge.start();
  forge.addRepo('acme/harness', undefined, { empty: true });
  harness = `${forge.url}/acme/harness.git`;
  dataDir = lab.dir('d-');
  bin = installPackage(lab.dir('app-', { onDisk: true }));
  env = lab.trust(forge);
});

after(() => lab.close(forge));

describe('installing from nothing', { timeout: 300_000 }, () => {
  it('starting or running the self-check before configuring says to run team-harness first', async () => {
    const start = await run(['start']);
    assert.equal(
      start.status,
      2,
      'a configuration problem exits with code 2, so systemd does not restart it over and over',
    );
    assert.match(start.stderr, /请运行 team-harness 完成安装向导/);
    const doctor = await run(['doctor']);
    assert.equal(doctor.status, 1);
    assert.match(doctor.stdout, /✓ 沙箱可正常启动[\s\S]*✗ 尚未配置\n +处理方法：运行 team-harness\n/);
  });

  it('configuring on the web page: the terminal instead of Feishu; an empty Harness repository connected by token gets the starting content; the key is neither shown nor written to the configuration', async () => {
    const web = await WebClient.start(bin, ['--data-dir', dataDir], env);
    try {
      const model = { with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key', key: KEY };
      await web.press('model-save', model);
      await web.press('terminal');
      assert.equal(
        web.at,
        'guide/start',
        'installation does not ask about the code platform and the Harness repository',
      );
      await web.open('guide/harness?change=1&on=github');
      const wrong = await web.press('harness-save', { on: 'github', url: harness, token: 'nope' });
      assert.match(text(wrong.body), /无法连接 .*请检查仓库名称，以及令牌是否具有该仓库的写入权限/);
      assert.match(wrong.body, new RegExp(`value="${harness}"`), 'the address entered is still there');
      const done = await web.press('harness-save', { on: 'github', url: harness, token: TOKEN });
      assert.match(text(done.body), /已将本机的 Harness 仓库搬到代码平台/);
      assert.match(forge.git('acme/harness', ['show', 'main:AGENTS.md']), /# Working agreement/);
      const config = readFileSync(join(dataDir, 'config.json'), 'utf8');
      for (const secret of [KEY, TOKEN]) {
        assert.ok(
          !(web.output + wrong.body + done.body + config).includes(secret),
          'the key should not appear on the screen or in the configuration',
        );
      }
      assert.equal(statSync(join(dataDir, 'secrets.json')).mode & 0o777, 0o600);
    } finally {
      await web.stop();
    }
  });

  it("an access configuration that refers to the brain's own credentials is refused (INV-01)", async () => {
    const file = join(dataDir, 'bad.json');
    writeFileSync(file, JSON.stringify(accessConfig(forge, { key: 'model', resources: ['acme/order-service'] })));
    const r = await run(['connect', file, '--yes']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /model 是服务自身使用的凭据/);
  });

  it("start, enable a group and say the first message; after changing the model's key, the next turn uses it without a restart", async () => {
    const b = lab.adopt(BrainProcess.launch(bin, ['start', '--data-dir', dataDir, '--as', 'pm-bob'], env));
    assert.match(await turn(b, '你好'), /收到「.*你好.*」。这是我们的第 1 轮对话/);

    const next = `thmodel_${randomBytes(16).toString('hex')}`;
    lab.mock.key = next;
    const set = await run(['key', 'set', 'model', '--owner', '小王', '--expires', '2020-01-01'], [next]);
    assert.match(set.stdout, /已更换凭据 model，立即生效/);
    assert.match(await turn(b, '还在吗'), /这是我们的第 2 轮对话/);
    const keys = await run(['key']);
    assert.match(keys.stdout, /^model：模型服务的 API Key，负责人 小王，2020-01-01 到期$/m);
    assert.ok(!keys.stdout.includes(next));
    assert.match((await run(['doctor'])).stdout, /! 凭据 model 已于 2020-01-01 到期，负责人：小王/);
    b.kill('SIGTERM');
    await b.exited;
  });

  it('carries on after a restart; within 3 seconds of a kill no processes are left, and it goes on after another start (INV-09)', async () => {
    const start = () => lab.adopt(BrainProcess.launch(bin, ['start', '--data-dir', dataDir, '--as', 'pm-bob'], env));
    lab.scripts.sleep = bash('test -e tried || { touch tried; sleep 297.6161; }; echo 好了');
    const b = start();
    assert.match(await turn(b, '还记得吗'), /这是我们的第 3 轮对话/);
    b.send('SCRIPT:sleep x');
    await until(() => processesWith('sleep 297.6161').length > 0, 60_000, 'sleep is running in the sandbox');
    b.kill('SIGKILL');
    await b.exited;
    await new Promise((r) => setTimeout(r, 3000));
    assert.deepEqual([...processesWith('sleep 297.6161'), ...processesWith(dataDir)], []);
    const again = start();
    await again.waitFor(/OUT<<好了>>/);
    assert.match(await turn(again, '继续'), /收到「继续」/);
  });
});
