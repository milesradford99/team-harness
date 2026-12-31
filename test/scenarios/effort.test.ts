// Acceptance (D-104): each bot's thinking effort. Claude Code, Pi and agy are real and the model is a mock, to see what
// the requests contain.
// - it really applies in the sandbox and in direct mode for all three agents; nothing is sent when it is not set;
// - it is chosen with the model in the admin console and saved only after verification; for a level the model does not
//   support, it says which ones work, and what is in use stays; changing the model does not quietly change it.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and the official program (test/support/agents.ts), and cannot
// run as root.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type Effort, readSettings, type Settings } from '../../src/config/index.ts';
import { agentPath, antigravityPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockGoogle } from '../support/mock-google.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
const google = new MockGoogle();
let env: Record<string, string>;

before(async () => {
  await lab.start('git', 'openssl');
  await google.start(lab.modelUrl);
  const home = lab.dir('home-');
  mkdirSync(join(home, '.gemini/antigravity-cli'), { recursive: true });
  writeFileSync(join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  mkdirSync(join(home, '.pi/agent'), { recursive: true });
  const mine = {
    ...{ baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: 'mine' },
    models: [{ id: 'think', reasoning: true }, { id: 'plain' }],
  };
  writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify({ providers: { mine } }));
  env = {
    ...{ HOME: home, PATH: `${antigravityPath(lab)}:${agentPath(lab)}:${process.env.PATH}` },
    ...{ ANTHROPIC_API_KEY: 'mine', ANTHROPIC_BASE_URL: lab.modelUrl },
    ...{ GEMINI_API_KEY: 'mine', GOOGLE_GEMINI_BASE_URL: google.url, AGY_CLI_DISABLE_AUTO_UPDATE: '1' },
  };
});
after(async () => {
  google.stop();
  await lab.close();
});

function dataDirFor(o: Partial<Settings>): string {
  const dataDir = lab.dir('e-');
  configure(dataDir, { modelUrl: lab.modelUrlInside, ...o });
  writeSecrets(dataDir, { model: 'k' });
  setupAccess(dataDir, [], ['admin add terminal:alice', ...(o.direct ? [] : ['open terminal:main'])]);
  return dataDir;
}
const start = (dataDir: string) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
const webFor = (dataDir: string) => WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);

interface Sent {
  model?: string;
  thinking?: { type: string; budget_tokens?: number };
  output_config?: { effort?: string };
}
/** Runs a task and returns the request sent to the model. */
async function sent(dataDir: string, words: string): Promise<Sent> {
  const b = start(dataDir);
  assert.match(await turn(b, words), new RegExp(`收到「[\\s\\S]*${words}`));
  b.kill('SIGTERM');
  await b.exited;
  const r = lab.mock.requests.findLast((x) => x.raw?.includes('"tools":[{') && x.lastUserMessage?.includes(words));
  return JSON.parse(r?.raw ?? '{}');
}
const box = (agent: 'claude-code' | 'pi', name: string, effort?: Effort) =>
  dataDirFor({ agent, model: { account: 'model', name, ...(effort ? { effort } : {}) } });

describe('thinking effort', { timeout: 300_000 }, () => {
  it('sandboxed Claude Code and Pi: sent when set, and Pi does not think when it is not', async () => {
    const claude = await sent(box('claude-code', 'claude-opus-5-5', 'xhigh'), '甲');
    assert.equal(claude.output_config?.effort, 'xhigh');
    const pi = await sent(box('pi', 'claude-opus-5-5', 'max'), '乙');
    assert.deepEqual([pi.thinking?.type, pi.output_config?.effort], ['adaptive', 'max']);
    const other = await sent(box('pi', 'deepseek-x', 'low'), '丙');
    assert.equal(other.thinking?.type, 'enabled');
    assert.ok((other.thinking?.budget_tokens ?? 0) >= 1024);
    const none = await sent(box('pi', 'deepseek-x'), '丁');
    assert.deepEqual([none.thinking, none.output_config], [undefined, undefined]);
  });

  it('direct Claude Code: chosen with the model and saved only after verification; used when taking over too', async () => {
    const dataDir = dataDirFor({ direct: {} });
    const now = () => readSettings(dataDir)?.direct;
    const web = await webFor(dataDir);
    try {
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      assert.match(await web.part('models'), /<select name="effort">.*默认，由智能体和模型决定.*value="max">最高</s);
      const done = await web.press('model-change', { model: 'opus', effort: 'xhigh' });
      assert.match(text(done.body), /已更换为 opus，思考强度为超高，验证通过/);
      assert.deepEqual([now()?.model, now()?.effort], ['opus', 'xhigh']);
      assert.match(await web.part('models'), /value="xhigh" selected/);
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      assert.equal(now()?.effort, 'xhigh', 'kept when verifying again');
      assert.equal((await sent(dataDir, '戊')).output_config?.effort, 'xhigh');
      const key = /^ {2}(\w+)/m.exec(th(dataDir, ['takeover']))?.[1] as string;
      const t = lab.adopt(
        BrainProcess.launch(process.execPath, [...NODE_ARGS, CLI, 'takeover', key, '--data-dir', dataDir], env),
      );
      assert.match(await t.waitFor(/claude --resume .*/), /--model 'opus' --effort 'xhigh'/);
    } finally {
      await web.stop();
    }
  });

  it('direct Pi: a level the model does not support is not saved, and it says which ones work', async () => {
    const dataDir = dataDirFor({ agent: 'pi', direct: { model: 'mine/think' } });
    const now = () => readSettings(dataDir)?.direct;
    const web = await webFor(dataDir);
    try {
      await web.press('model-change', { model: 'mine/think', effort: 'medium' });
      assert.deepEqual([now()?.model, now()?.effort], ['mine/think', 'medium']);
      const high = await web.press('model-change', { model: 'mine/think', effort: 'max' });
      assert.match(
        text(high.body),
        /模型未更换。模型 mine\/think 不支持思考强度“最高”。可选的有：关闭、极低、低、中、高/,
      );
      const none = await web.press('model-change', { model: 'mine/plain', effort: 'low' });
      assert.match(text(none.body), /模型未更换。模型 mine\/plain 不支持.*该模型不能调整思考强度，请选择“默认”/);
      assert.deepEqual([now()?.model, now()?.effort], ['mine/think', 'medium']);
      const { thinking } = await sent(dataDir, '庚');
      assert.deepEqual([thinking?.type, (thinking?.budget_tokens ?? 0) > 1024], ['enabled', true]);
    } finally {
      await web.stop();
    }
  });

  it('Antigravity: models that differ only in level are merged into one, with the level chosen separately; a level the model lacks is not saved', async () => {
    const dataDir = dataDirFor({ agent: 'antigravity', direct: {} });
    const now = () => readSettings(dataDir)?.direct;
    const web = await webFor(dataDir);
    try {
      await web.press('direct-save', { agent: 'antigravity', account: 'machine' });
      const page = await web.part('models');
      assert.match(page, /<option value="gemini-4-neon">/);
      assert.doesNotMatch(page, /<option value="gemini-4-neon-high"/);
      assert.match(page, /value="low">低</);
      const done = await web.press('model-change', { model: 'gemini-4-neon', effort: 'low' });
      assert.match(text(done.body), /已更换为 gemini-4-neon，思考强度为低，验证通过/);
      const bad = await web.press('model-change', { model: 'gemini-4-neon', effort: 'max' });
      assert.match(text(bad.body), /模型未更换。模型 gemini-4-neon 不支持思考强度“最高”。可选的有：低、中、高、超高/);
      assert.deepEqual([now()?.model, now()?.effort], ['gemini-4-neon', 'low']);
      const { model, output_config: how } = await sent(dataDir, '己');
      assert.deepEqual([model, how?.effort], ['gemini-4-neon', 'LOW'], 'HIGH when none is chosen');
      assert.match(th(dataDir, ['usage']), /gemini-4-neon-low/, 'usage shows the level actually used');
    } finally {
      await web.stop();
    }
  });

  it("sandbox mode: asks once in the agent's own way before saving; not saved when the provider does not support it, and a level the agent lacks is explained", async () => {
    const dataDir = box('claude-code', 'claude-opus-5-5');
    const now = () => readSettings(dataDir)?.model;
    const web = await webFor(dataDir);
    try {
      await web.press('model-change', { other: 'claude-opus-5-5', effort: 'high' });
      assert.equal(now()?.effort, 'high');
      assert.match(lab.mock.requests.at(-2)?.raw ?? '', /"output_config":\{"effort":"high"\}/);
      lab.mock.missing = 'claude-old';
      const bad = await web.press('model-change', { other: 'claude-old', effort: 'max' });
      assert.match(text(bad.body), /模型未更换/);
      assert.deepEqual([now()?.name, now()?.effort], ['claude-opus-5-5', 'high']);
      const wrong = await web.press('model-change', { other: 'claude-opus-5-5', effort: 'minimal' });
      assert.match(text(wrong.body), /模型未更换。Claude Code 不支持思考强度“极低”/);
      assert.equal(now()?.effort, 'high');
    } finally {
      lab.mock.missing = undefined;
      await web.stop();
    }
  });
});
