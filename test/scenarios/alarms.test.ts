// Acceptance: when every task would fail and the person asking cannot help it, admins are told privately, once, and
// once more after recovery (D-81).
// The network line is in line.test.ts; when something counts as broken and how often to say it is in
// src/brain/login-watch.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { Secrets } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { type BrainProcess, CLI, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
before(() => lab.start());
afterEach(async () => {
  await lab.killBrains();
  lab.mock.key = undefined;
});
after(() => lab.close());

/** Retries after a while need not wait a minute here. */
const SOON = { TH_RETRY_MS: '500,500', TH_LOOK_MS: '200' };
/** Hidden content in the form for changing a key. */
const hidden = (body: string, name: string) =>
  new RegExp(`do/account-key[\\s\\S]*?name="${name}" value="([^"]*)"`).exec(body)?.[1] ?? '';
const DAY = 24 * 3600_000;
const count = (b: BrainProcess, re: RegExp) => b.output.match(re)?.length ?? 0;
const day = (n: number) => new Date(Date.now() + n * DAY).toLocaleDateString('sv-SE');

describe('failures are reported to admins', { timeout: 240_000 }, () => {
  it('sandbox mode, the key stops working: stops after one retry instead of three minutes; admins are told once, and a new key needs no restart', async () => {
    const dataDir = lab.dir('d-');
    writeSecrets(dataDir, { model: 'revoked' });
    setupAccess(dataDir, [], ['admin add terminal:alice', 'open terminal:main']);
    const b = lab.brain({ dataDir, user: 'pm-bob', env: SOON });
    // Succeeded once before: with a service that was used, the page goes straight to the admin console, not the wizard.
    assert.match(await turn(b, '零'), /收到「零」/);
    lab.mock.key = 'good';
    const at = Date.now();
    assert.match(await turn(b, '一'), /模型服务认证失败，请联系管理员检查 API Key/);
    assert.ok(Date.now() - at < 60_000, `took ${Date.now() - at} ms`);
    await b.waitFor(/^\[私聊 alice\] .*模型服务认证失败，任务无法执行/, 10_000);
    assert.doesNotMatch(await turn(b, '二'), /稍后自动重试/, 'no retry once it is known to be broken');
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(count(b, /任务无法执行/g), 1);
    // The overview states the conclusion first and changes the key right there; the task list says why.
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
    try {
      const home = await web.open('');
      assert.match(home.body, /<h1>机器人「第一个机器人」无法访问模型<\/h1>/);
      assert.match(text(home.body), /待处理 .*更换 API Key.*失败 模型服务认证失败/);
      assert.match(text((await web.open('sessions')).body), /失败 模型服务认证失败，请联系管理员检查 API Key/);
      await web.open('');
      const [account, name] = ['account', 'name'].map((k) => hidden(home.body, k)) as [string, string];
      const still = await web.press('account-key', { account, name, key: 'worse' });
      assert.match(
        still.body,
        /<h1>机器人「第一个机器人」无法访问模型[\s\S]*API Key 未更换/,
        'still there when the change failed',
      );
      const fixed = await web.press('account-key', { account, name, key: 'good' });
      assert.match(text(fixed.body), /API Key 已更换，立即生效/);
      assert.doesNotMatch(fixed.body, /无法访问模型/, 'earlier failures no longer count after the change');
      const why = await web.open('why?who=terminal:pm-bob&group=terminal:main');
      assert.match(
        text(why.body),
        /各项检查均已通过，但最近一次任务没有完成/,
        'it has just failed, so it cannot simply say it works',
      );
    } finally {
      await web.stop();
    }
    assert.match(await turn(b, '三'), /收到「.*三」/);
    await b.waitFor(/^\[私聊 alice\] .*模型服务已恢复/, 10_000);
  });

  it('direct mode, the sign-in stops working: also stops quickly and tells admins privately', async () => {
    const dataDir = lab.dir('d-');
    setupAccess(dataDir, [], ['admin add terminal:alice']);
    const home = lab.dir('home-');
    mkdirSync(join(home, '.claude'));
    lab.mock.key = 'good';
    const env = {
      HOME: home,
      PATH: agentPath(lab),
      ANTHROPIC_BASE_URL: lab.modelUrl,
      ANTHROPIC_API_KEY: 'old',
      ...SOON,
    };
    const b = lab.brain({ dataDir, settings: { direct: {} }, env });
    const at = Date.now();
    assert.match(await turn(b, '一'), /智能体的登录或 API Key 已失效，请联系管理员检查/);
    assert.ok(Date.now() - at < 60_000, `took ${Date.now() - at} ms`);
    await b.waitFor(/^\[私聊 alice\] .*模型服务认证失败，任务无法执行/, 10_000);
  });

  // When and how often are in src/brain/key-expiry.test.ts; this only checks that the service really reaches an admin.
  it('a credential about to expire: tells admins privately', async () => {
    const dataDir = lab.dir('d-');
    setupAccess(dataDir, [], ['admin add terminal:alice', 'open terminal:main']);
    new Secrets(dataDir).set({ name: 'github', expires: day(10) }, 'x');
    await lab.brain({ dataDir }).waitFor(/^\[私聊 alice\] .*凭据 github 将于 .* 到期，剩余 10 天/, 30_000);
  });
});
