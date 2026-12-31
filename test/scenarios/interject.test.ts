// Acceptance (D-70): when the requester adds something halfway through a task, the real Claude Code and Pi (both in the
// sandbox, with a mock model) read it after the current step; same turn, same card, no new turn. Others speaking is in
// the contract test interject.test.ts.
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { processesWith, until } from '../support/brain.ts';
import { Lab, rows, setupAccess } from '../support/lab.ts';

const lab = new Lab();
let path = '';

before(async () => {
  await lab.start();
  path = agentPath(lab);
  const step = (tool: string) => [{ tool, input: { command: 'sleep 4.{{arg}}' } }, { text: '没读到补充' }];
  Object.assign(lab.scripts, {
    'steer-claude-code': step('Bash'),
    'steer-pi': step('bash'),
    background: [
      { tool: 'Bash', input: { command: 'sleep 9.{{arg}}', description: '跑测试', run_in_background: true } },
      { text: '已放到后台' },
    ],
    endless: [
      { tool: 'Bash', input: { command: 'sleep 600.{{arg}}', description: '起服务', run_in_background: true } },
      { text: '第一版已经改好' },
    ],
  });
});
after(() => lab.close());

const start = (agent: 'claude-code' | 'pi') => {
  const dataDir = lab.dir('in-');
  setupAccess(dataDir, [], ['open terminal:main']);
  return { dataDir, b: lab.brain({ dataDir, user: 'alice', env: { PATH: path }, settings: { agent } }) };
};
const statuses = (dataDir: string) => rows(dataDir, 'SELECT status FROM turns ORDER BY id').map((r) => r.status);

describe('adding something halfway through a task', { timeout: 180_000 }, () => {
  for (const [agent, mark] of [
    ['claude-code', '7171'],
    ['pi', '7272'],
  ] as const) {
    it(`${agent}: read after the current step, in the same turn`, async () => {
      const { dataDir, b } = start(agent);
      b.send(`SCRIPT:steer-${agent} ${mark}`);
      await until(() => processesWith(`sleep 4.${mark}`).length > 0, 60_000, 'running');
      b.send('每页条数也改成 50');
      await b.waitFor(/已收到补充，当前步骤完成后处理/);
      await b.waitFor(/ 机器人: ✓ /u);
      assert.doesNotMatch(b.output, /没读到补充/, 'the next model request already has it');
      assert.deepEqual(statuses(dataDir), ['done', 'joined']);
      b.send('还记得吗');
      await b.waitFor(/收到「还记得吗」/);
      assert.match(lab.mock.requests.at(-1)?.raw ?? '', /每页条数也改成 50/, 'it is in the conversation record');
      b.kill('SIGTERM');
      await b.exited;
    });
  }

  it('the main work is done and a command still runs in the background: an addition is read at once, and the turn ends as usual', async () => {
    const { dataDir, b } = start('claude-code');
    b.send('SCRIPT:background 7373');
    await b.waitFor(/已回答，还有 1 个后台任务在运行/);
    assert.match(b.output, /正在运行：跑测试。/, 'says what it waits for');
    b.send('先说说进展');
    await until(() => lab.mock.requests.some((r) => r.raw?.includes('先说说进展')), 60_000, 'read');
    assert.ok(processesWith('sleep 9.7373').length > 0, 'the background one is not done yet');
    await b.waitFor(/ 机器人: ✓ /u);
    assert.deepEqual(statuses(dataDir), ['done', 'joined']);
    b.kill('SIGTERM');
    await b.exited;
  });

  it('answered, but a background command never ends: "Stop waiting" ends it as done and stops the command too', async () => {
    const { dataDir, b } = start('claude-code');
    b.send('SCRIPT:endless 7474');
    await b.waitFor(/已回答，还有 1 个后台任务在运行/);
    b.send('/click reply:1 stop');
    await b.waitFor(/ 机器人: ✓ /u);
    assert.match(b.output, /第一版已经改好/);
    assert.doesNotMatch(b.output, /已停止/);
    assert.deepEqual(statuses(dataDir), ['done']);
    await until(() => processesWith('sleep 600.7474').length === 0, 10_000, 'was stopped');
    b.kill('SIGTERM');
    await b.exited;
  });
});
