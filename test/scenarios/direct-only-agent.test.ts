// Acceptance (D-92): Antigravity works only in direct mode. Wherever sandbox mode is chosen, it cannot be, with the
// reason, and is never quietly replaced by another agent.
// - sandbox mode with Antigravity on the command line or in config.json is an error that says what to change;
// - a bot using it (the first or another) that switches to sandbox mode must choose another agent, and what is in use
//   stays until then.
//
// The team-harness page and command line are real; the model and Feishu are mocks, and agy does not run. Needs Linux,
// and cannot run as root.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { text, WebClient } from '../support/web-client.ts';

const WHY = /Antigravity 仅支持直连模式：Google 账号的登录凭据只能由官方程序使用/;
const SECOND = 'cli_00000000000000b2';
const KEY = 'sk-model';
const lab = new Lab([], { inMemory: true });
let feishu: MockFeishu;
let env: Record<string, string>;

before(async () => {
  await lab.start();
  lab.mock.key = KEY;
  feishu = await MockFeishu.start();
  env = { HOME: lab.dir('home-'), PATH: agentPath(lab), ANTHROPIC_BASE_URL: lab.modelUrl, ANTHROPIC_API_KEY: KEY };
});
after(async () => {
  feishu?.close();
  await lab.close();
});

const run = (...args: string[]) => BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, ...args], env);
const config = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'));
const service = () => ({ with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key', key: KEY });

/** The first bot and another one both use Antigravity in direct mode, already configured. */
function direct(): string {
  const dataDir = lab.dir('do-');
  const own = { agent: 'antigravity' as const, direct: {} };
  configure(dataDir, {
    ...{ modelUrl: '', ...own, feishu: { appId: APP_ID, domain: feishu.url } },
    bots: [{ name: '代码助手', feishu: { appId: SECOND, domain: feishu.url }, ...own }],
  });
  writeSecrets(dataDir, { feishu: APP_SECRET });
  setupAccess(dataDir, [], ['admin add feishu:on_ops']);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  return dataDir;
}

describe('an agent that works only in direct mode', { timeout: 300_000 }, () => {
  it('command line and config.json: sandbox mode with Antigravity is an error with the reason and what to change', async () => {
    const fresh = join(lab.dir('new-'), 'fresh');
    const flags = await run('--agent', 'antigravity', '--data-dir', fresh);
    assert.notEqual(flags.status, 0);
    assert.match(flags.stderr, WHY);
    assert.match(flags.stderr, /请加上 --direct/);

    const dataDir = lab.dir('sb-');
    configure(dataDir, { modelUrl: lab.modelUrl });
    const was = config(dataDir);
    const later = await run('--agent', 'antigravity', '--data-dir', dataDir);
    assert.match(later.stderr, /仅支持直连模式[\s\S]*“机器人”中将第一个机器人切换到直连模式/);
    assert.deepEqual(config(dataDir), was);
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...was, agent: 'antigravity' }));
    const started = await run('start', '--data-dir', dataDir);
    assert.notEqual(started.status, 0);
    assert.match(started.stderr, WHY);
    assert.match(started.stderr, /添加 direct 改用直连模式，或将 agent 改为/);
  });

  it('admin console: switching to sandbox mode needs another agent, and nothing changes until then; switching back is still Antigravity', async () => {
    const dataDir = direct();
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
    try {
      const was = config(dataDir);
      const page = await web.open('guide/model?with=other');
      assert.match(text(page.body), WHY);
      assert.match(text(page.body), /需要更换智能体/);
      assert.doesNotMatch(page.body, /<option value="antigravity"/);
      const none = await web.press('model-save', { ...service(), agent: '' });
      assert.match(text(none.body), /配置未保存。请选择沙箱模式使用的智能体/);
      const forced = await web.press('model-save', { ...service(), agent: 'antigravity' });
      assert.match(text(forced.body), /配置未保存。Antigravity 仅支持直连模式/);
      assert.deepEqual(config(dataDir), was, 'what is in use stays until a choice is made');
      const moved = await web.press('model-save', { ...service(), agent: 'pi' });
      assert.match(text(moved.body), /已切换到沙箱模式/);
      assert.equal(config(dataDir).agent, 'pi');
      assert.equal(config(dataDir).direct, undefined);

      await web.press('mode', { to: 'direct' });
      assert.equal(config(dataDir).agent, 'antigravity');
      const back = text((await web.open('guide/model?with=anthropic')).body);
      assert.match(back, /需要更换智能体[\s\S]*切换后使用原来在沙箱模式中的 Pi/);
    } finally {
      await web.stop();
    }
  });

  it('other bots: the sandbox form has no Antigravity and says why; it saves neither an empty choice nor a forced one', async () => {
    const dataDir = direct();
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
    try {
      const was = config(dataDir);
      const page = await web.open(`bots/${SECOND}?run=sandbox`);
      assert.match(text(page.body), WHY);
      assert.doesNotMatch(page.body, /<option value="antigravity"/);
      for (const [agent, why] of [
        ['', /请选择沙箱模式使用的智能体/],
        ['antigravity', WHY],
      ] as const) {
        const said = await web.press('bot-sandbox', { bot: SECOND, ...service(), agent });
        assert.match(text(said.body), why);
      }
      assert.deepEqual(config(dataDir), was);
      await web.press('bot-sandbox', { bot: SECOND, ...service(), agent: 'claude-code' });
      const [bot] = config(dataDir).bots;
      assert.deepEqual([bot.agent, bot.direct], ['claude-code', undefined]);
    } finally {
      await web.stop();
    }
  });
});
