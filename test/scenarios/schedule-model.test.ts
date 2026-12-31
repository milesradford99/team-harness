// Acceptance (D-107): when a scheduled task has its own model, automatic runs really use it, while ordinary tasks still
// use the bot's. The service, Claude Code and Pi are real; the model is a mock.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and the official program (test/support/agents.ts), and cannot
// run as root.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, it } from 'node:test';
import type { Settings } from '../../src/config/index.ts';
import { ScheduleStore } from '../../src/session/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';

const lab = new Lab();
let env: Record<string, string>;
before(async () => {
  await lab.start('git', 'openssl');
  env = {
    ...{ HOME: lab.dir('home-'), PATH: `${agentPath(lab)}:${process.env.PATH}` },
    ...{ ANTHROPIC_API_KEY: 'mine', ANTHROPIC_BASE_URL: lab.modelUrl },
  };
});
after(() => lab.close());

const RUNS: [string, Partial<Settings>][] = [
  ['沙箱里的 Claude Code', { agent: 'claude-code', model: { account: 'model', name: 'claude-sonnet-5-5' } }],
  ['沙箱里的 Pi', { agent: 'pi', model: { account: 'model', name: 'claude-sonnet-5-5' } }],
  ['直连的 Claude Code', { direct: { model: 'claude-sonnet-5-5', effort: 'low' } }],
];
for (const [name, settings] of RUNS)
  it(`${name}: automatic runs use the chosen model and thinking effort, and ordinary tasks stay the same`, {
    timeout: 120_000,
  }, async () => {
    const dataDir = lab.dir('sm-');
    configure(dataDir, { modelUrl: lab.modelUrlInside, ...settings });
    writeSecrets(dataDir, { model: 'k' });
    setupAccess(dataDir, [], ['admin add terminal:alice', ...(settings.direct ? [] : ['open terminal:main'])]);
    const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
    const store = new ScheduleStore(db);
    const when = { cron: '0 9 * * *', zone: 'Asia/Shanghai' };
    store.add({
      ...{ state: 'active', nextAt: Date.now() + 1e9, runFirst: true, fails: 0, createdAt: Date.now() },
      owner: { channel: 'terminal', id: 'alice', name: 'alice' },
      home: { space: 'main', thread: '' },
      spec: { version: 1, rev: 1, title: '巡检', what: '定时的那一句', when, quiet: false, writes: [] },
      model: { name: 'claude-opus-5-5', effort: 'high' },
    });
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
    const brain = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    // Waits until it has finished speaking in the thread, not for the database: that is marked done first, and the
    // later "已完成" (done) would be taken for the end of the next message.
    await brain.waitFor(/^\[task1\] 机器人: ✓/);
    await turn(brain, '平时的那一句');
    brain.kill('SIGTERM');
    await brain.exited;
    db.close();
    const sent = (words: string) => {
      const r = lab.mock.requests.findLast((x) => x.raw?.includes('"tools":[{') && x.lastUserMessage?.includes(words));
      const { model, output_config: how } = JSON.parse(r?.raw ?? '{}');
      return [model, how?.effort];
    };
    assert.deepEqual(sent('定时的那一句'), ['claude-opus-5-5', 'high']);
    assert.equal(sent('平时的那一句')[0], 'claude-sonnet-5-5');
  });
