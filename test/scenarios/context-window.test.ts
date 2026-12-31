// Acceptance (D-106): each bot's context window. Claude Code, Pi and agy are real; the mock model reports as many
// tokens as the test says, to see whether they compact on time.
// - every agent really compacts by the window it was given; how the window is worked out is in
//   src/executor/context-window.test.ts;
// - it is chosen with the model in the admin console, applies however the agent runs, and comes along when someone
//   takes over; changing the model or verifying again does not quietly change it.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and the official program (test/support/agents.ts), and cannot
// run as root.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type DirectRun, readSettings, type Settings } from '../../src/config/index.ts';
import { agentPath, antigravityPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockGoogle } from '../support/mock-google.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
const google = new MockGoogle();
let env: Record<string, string>;
let home: string;

const PI_OWN = { defaultThinkingLevel: 'low' };
const put = (file: string, body: object) => {
  mkdirSync(join(home, file, '..'), { recursive: true });
  writeFileSync(join(home, file), JSON.stringify(body));
};

before(async () => {
  await lab.start('git', 'openssl');
  await google.start(lab.modelUrl);
  home = lab.dir('home-');
  put('.gemini/antigravity-cli/settings.json', { modelProvider: 'gemini' });
  const mine = {
    ...{ baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: 'mine' },
    models: [{ id: 'big', reasoning: true, contextWindow: 1_000_000 }],
  };
  put('.pi/agent/models.json', { providers: { mine } });
  put('.pi/agent/settings.json', PI_OWN);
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
  const dataDir = lab.dir('w-');
  configure(dataDir, { modelUrl: lab.modelUrlInside, ...o });
  writeSecrets(dataDir, { model: 'k' });
  setupAccess(dataDir, [], ['admin add terminal:alice', ...(o.direct ? [] : ['open terminal:main'])]);
  return dataDir;
}
const box = (agent: 'claude-code' | 'pi', name: string, context?: number) =>
  dataDirFor({ agent, model: { account: 'model', name, ...(context ? { context } : {}) } });
const own = (agent: 'claude-code' | 'pi' | 'antigravity', direct: DirectRun) => dataDirFor({ agent, direct });

/** What each of the three says when it asks for a summary. */
const SUMMARY = /create a detailed summary|summarization assistant|continuation summary/i;
/** Long enough for Pi to have something to compact: it always keeps the latest 20,000 tokens or so. */
const LONG = ' word'.repeat(24_000);

/**
 * With this many tokens reported each time, does it compact over three messages in one conversation? Claude Code does
 * not compact on the first message of a resumed session, hence three.
 */
async function compacts(dataDir: string, sizes: number[]): Promise<boolean[]> {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  const b = lab.adopt(BrainProcess.launch(process.execPath, args, env));
  const seen: boolean[] = [];
  try {
    for (const used of sizes) {
      const from = lab.mock.requests.length;
      lab.mock.used = used;
      for (const n of [1, 2, 3]) await turn(b, `第${n}句，${used}${LONG}`);
      seen.push(lab.mock.requests.slice(from).some((r) => SUMMARY.test(r.raw ?? '')));
    }
  } finally {
    lab.mock.used = 100;
    b.kill('SIGTERM');
    await b.exited;
  }
  return seen;
}

describe('context window', { timeout: 300_000 }, () => {
  it('sandboxed Claude Code: compacts at the default window, and not with a larger one', async () => {
    assert.deepEqual(await compacts(box('claude-code', 'claude-sonnet-5-6'), [380_000]), [true]);
    assert.deepEqual(await compacts(box('claude-code', 'glm-x', 1_000_000), [380_000]), [false]);
  });

  it('sandboxed Pi: uses the setting, not its own 128,000', async () => {
    assert.deepEqual(await compacts(box('pi', 'claude-opus-5-5', 400_000), [350_000]), [false]);
  });

  it("direct Pi: a large one is brought down to 400,000, without touching the machine's settings or this bot's thinking effort", async () => {
    assert.deepEqual(await compacts(own('pi', { model: 'mine/big', effort: 'high' }), [390_000]), [true]);
    const { thinking } = JSON.parse(lab.mock.requests.findLast((r) => r.raw?.includes('"tools":[{'))?.raw ?? '{}');
    assert.ok(thinking?.budget_tokens > 8_192, `still "high", not the machine's default "low"`);
    assert.deepEqual(JSON.parse(readFileSync(join(home, '.pi/agent/settings.json'), 'utf8')), PI_OWN);
  });

  it('Antigravity: uses the setting', async () => {
    assert.deepEqual(await compacts(own('antigravity', { context: 150_000 }), [160_000]), [true]);
  });

  it('chosen with the model in the admin console; kept when verifying again, not saved when out of range, and used when taking over', async () => {
    const dataDir = own('claude-code', {});
    const now = () => readSettings(dataDir)?.direct;
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
    try {
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      assert.match(await web.part('models'), /<select name="context">.*默认，最大 40 万 token.*20 万 token/s);
      const done = await web.press('model-change', { model: 'opus', context: '200000' });
      assert.match(text(done.body), /已更换为 opus，上下文窗口为 20 万 token，验证通过/);
      assert.match(await web.part('models'), /value="200000" selected/);
      await web.press('direct-save', { agent: 'claude-code', account: 'machine' });
      assert.equal(now()?.context, 200_000);
      const bad = await web.press('model-change', { model: 'opus', context: '5000' });
      assert.match(text(bad.body), /direct\.context 应为 100000 到 1000000 之间的整数/);
      assert.equal(now()?.context, 200_000);
      assert.deepEqual(await compacts(dataDir, [180_000]), [true]);
      const key = /^ {2}(\w+)/m.exec(th(dataDir, ['takeover']))?.[1] as string;
      const args = [...NODE_ARGS, CLI, 'takeover', key, '--data-dir', dataDir];
      const t = lab.adopt(BrainProcess.launch(process.execPath, args, env));
      await t.waitFor(/&& CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000 claude --resume .* --model 'opus'/);
      await web.press('model-change', { model: 'opus' });
      assert.equal(now()?.context, undefined, 'back to the default');
    } finally {
      await web.stop();
    }
  });
});
