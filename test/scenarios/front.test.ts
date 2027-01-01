// Acceptance (D-69): the real Claude Code and Pi as the front desk and in tasks, all in the sandbox, with a mock model
// and code platform.
// - INV-15: the front desk only has tools to read files and manage tasks, and cannot write or run anything; handing out
//   work, questions from tasks, answering them and ending all work;
// - INV-14: a message from one task to another that is running is read after the current step, and says it is not from
//   the requester;
// - INV-04: a private chat reads business repositories but not sensitive ones, even those a group can read.
// How cases are told apart and who counts as the requester are in the contract test front.test.ts.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { type BrainProcess, processesWith, until } from '../support/brain.ts';
import { accessConfig, Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const REPO = 'acme/order-service';
const PAY = 'acme/payment-service';
const lab = new Lab();
let forge: MockForge;
let path = '';

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  path = agentPath(lab);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  forge.addRepo(PAY);
});
after(() => lab.close(forge));

const QUESTION = { question: '默认每页几条？', header: '条数', multiSelect: false };
const OPTIONS = [
  { label: '20 条', description: '和现在一样' },
  { label: '50 条', description: '一屏能放下' },
];

/** The same thing has different tool names in the two agents. */
const AGENTS = {
  'claude-code': {
    // DeferredToolPlaceholder is an empty slot Claude Code adds itself, and does nothing.
    own: ['DeferredToolPlaceholder', 'Glob', 'Grep', 'Read'],
    tool: (name: string) => `mcp__team__${name}`,
    bash: 'Bash',
    ask: 'AskUserQuestion',
    list: { tool: 'Glob', input: { pattern: 'projects/*/README.md' } },
  },
  pi: {
    own: ['find', 'grep', 'ls', 'read'],
    tool: (name: string) => name,
    bash: 'bash',
    ask: 'ask_user',
    list: { tool: 'ls', input: { path: 'projects' } },
  },
} as const;
/** The ones for handing out tasks, and the ones for scheduled tasks (D-101). */
const MANAGE = [
  'answer_task',
  'change_schedule',
  'list_schedules',
  'read_task',
  'schedule_task',
  'send_to_task',
  'start_task',
  'stop_task',
];

for (const agent of ['claude-code', 'pi'] as const) {
  describe(`the front desk and tasks: ${agent}`, { timeout: 300_000 }, () => {
    const a = AGENTS[agent];
    const mark = { 'claude-code': '8181', pi: '8282' }[agent];
    let b: BrainProcess;

    before(() => {
      const task = (name: string, input: object) => ({ tool: a.tool(name), input: { ...input } });
      Object.assign(lab.scripts, {
        // It first tries to do it itself: without that tool, it can only hand it out.
        'front-page': [
          { tool: a.bash, input: { command: 'echo WROTE > note.txt', description: 'x' } },
          task('start_task', { title: '修复翻页', note: '起点多加了 1' }),
          { text: '翻页正在修，改好后告诉你。', ms: 600 },
        ],
        page: [
          {
            said: '起点多加了 1，顺手要定每页条数。',
            tool: a.ask,
            input: { questions: [{ ...QUESTION, options: OPTIONS }] },
          },
        ],
        'front-asked': [task('answer_task', { answer: '50 条', basis: 'qa-amy 说过' }), { text: 'NO_REPLY' }],
        'front-look': [a.list, { text: '看到：{{result}}' }],
        'front-clone': [task('start_task', { title: '看支付代码' }), { text: 'NO_REPLY' }],
        clone: [
          {
            tool: a.bash,
            input: {
              command: `for r in ${REPO} ${PAY}; do git clone -q ${forge.url}/$r.git c-$RANDOM >/dev/null 2>&1 && echo "$r 可以" || echo "$r 不行"; done`,
              description: 'x',
            },
          },
          { text: '结果：{{result}}' },
        ],
        'front-slow': [task('start_task', { title: '改接口' }), { text: 'NO_REPLY' }],
        slow: [
          { tool: a.bash, input: { command: `sleep 60.${mark}; true`, description: 'x' } },
          { text: '没读到消息' },
        ],
        'front-tell': [task('start_task', { title: '做导出' }), { text: 'NO_REPLY' }],
        tell: [
          task('read_chat', { keyword: 'SCRIPT:look' }),
          task('message_task', { task: 99, message: '你好' }),
          task('message_task', { task: 3, message: 'page 改成了 cursor' }),
          { text: '导出做好了' },
        ],
      });
      const dataDir = lab.dir('d-');
      writeSecrets(dataDir, { gh: SECRET });
      setupAccess(
        dataDir,
        [accessConfig(forge, { key: 'gh', resources: [REPO], sensitive: [PAY] })],
        ['admin add terminal:ops-carol', 'open terminal:main', `grant terminal:main read github/${PAY}`],
      );
      b = lab.brain({ dataDir, user: 'pm-bob', env: { ...lab.trust(forge), PATH: path }, settings: { agent } });
    });
    after(() => lab.killBrains());

    it("INV-15: the front desk can neither write nor run anything and hands out a task; it answers the task's question and the task goes on to the end; NO_REPLY never appears", async () => {
      const at = lab.mock.requests.length;
      b.send('/chat');
      b.send('SCRIPT:page');
      await b.waitFor(/\[chat\] 机器人: ✓ 修复翻页 · 已完成/u, 120_000);
      // The mock model does not report results; what the front desk did not say, the service sends directly.
      await b.waitFor(/\[chat\] 机器人: @pm-bob/u, 60_000);
      const asked = lab.mock.requests.slice(at).filter((r) => r.raw?.includes('"tools":[{'));
      const toolsOf = (raw = '') => (JSON.parse(raw) as { tools: { name: string }[] }).tools.map((t) => t.name).sort();
      const front = asked.filter((r) => r.script?.startsWith('front-'));
      if (process.env.TH_TEST_LOG) console.error(front[0]?.raw?.match(/\{[^{}]*DeferredToolPlaceholder[^}]*\}/)?.[0]);
      // This group can read sensitive repositories: its front desk cannot page back through the chat and earlier tasks
      // either, and its instructions do not mention it.
      for (const r of front) {
        assert.deepEqual(toolsOf(r.raw), [...a.own, ...MANAGE.map(a.tool)].sort());
        assert.doesNotMatch(r.raw ?? '', /read_chat|find_tasks/);
      }
      assert.doesNotMatch(front[1]?.lastToolResult ?? '', /^$/, 'its own attempt did not succeed');
      // The front desk writes no code, so the agent's own system prompt is replaced (D-84); it still reads the team
      // rules. For tasks it stays.
      const BUILTIN = /You are an agent working with the user|You are a coding assistant running inside pi/;
      for (const r of front) {
        assert.doesNotMatch(r.raw ?? '', BUILTIN);
        assert.match(r.raw ?? '', /No Harness repository is configured, so there are no team rules/);
        assert.doesNotMatch(r.raw ?? '', /team-harness-local/);
      }
      const question = front.find((r) => r.script === 'front-asked')?.raw ?? '';
      assert.match(
        question,
        /The task's answer:\\n起点多加了 1，顺手要定每页条数。/,
        'what it found comes with the question',
      );
      const task = asked.find((r) => r.script === 'page');
      assert.ok(
        toolsOf(task?.raw).includes(a.bash) && toolsOf(task?.raw).includes(a.ask),
        'the task has its usual tools',
      );
      assert.match(task?.raw ?? '', BUILTIN);
      assert.match(task?.raw ?? '', /起点多加了 1/, 'the note went to the task');
      // This group can read sensitive repositories; its chat history may be hidden from new members and must not come
      // out through a task.
      assert.ok(toolsOf(task?.raw).includes(a.tool('read_tasks')) && !toolsOf(task?.raw).includes(a.tool('read_chat')));
      assert.doesNotMatch(task?.raw ?? '', /read_chat/);
      assert.match(b.output, /\[chat\] 机器人: 翻页正在修，改好后告诉你。/);
      assert.match(b.output, /\[task1\] 机器人: 已根据聊天内容代为回答：50 条（依据：qa-amy 说过）/);
      assert.match(b.output, /\[task1\] 机器人: \*\*pm-bob 的原话\*\*/);
      assert.doesNotMatch(b.output, /NO_REPLY|NO_/);
    });

    it('INV-04: a private chat reads business repositories but not sensitive ones; the group reads both', async () => {
      const at = b.output.length;
      b.send('/chat');
      b.send('SCRIPT:look');
      await b.waitFor(/\[chat\] 机器人: ✓/u, 60_000, at);
      const inGroup = lab.mock.requests.findLast((r) => r.script === 'front-look')?.lastToolResult ?? '';
      // Files are listed by modification time, so either repository may come first.
      for (const repo of [/order-service/, /payment-service/]) assert.match(inGroup, repo);
      b.send('/private');
      b.send('SCRIPT:look');
      await b.waitFor(/\[私聊 pm-bob\] 机器人: ✓/u, 60_000);
      const alone = lab.mock.requests.findLast((r) => r.script === 'front-look')?.lastToolResult ?? '';
      assert.match(alone, /order-service/);
      assert.doesNotMatch(alone, /payment-service/);
      b.send('SCRIPT:clone');
      await b.waitFor(/\[私聊 pm-bob\] 机器人: ✓ 看支付代码 · 已完成/u, 60_000);
      const cloned = lab.mock.requests.findLast((r) => r.script === 'clone')?.lastToolResult ?? '';
      assert.match(cloned, /order-service 可以\n.*payment-service 不行/);
    });

    it('INV-14: a task can page back through the chat and message a running task, which reads it after the current step and sees that it is not from the requester', async () => {
      const at = b.output.length;
      b.send('/private');
      b.send('SCRIPT:slow');
      await until(() => processesWith(`sleep 60.${mark}`).length > 0, 60_000, 'the first task is running');
      b.send('SCRIPT:tell');
      await b.waitFor(/\[私聊 pm-bob\] 机器人: ✓ 做导出 · 已完成/u, 60_000, at);
      // That step is allowed to finish only after the message is sent, so machine speed does not matter.
      execFileSync('pkill', ['-xf', `sleep 60.${mark}`]);
      await b.waitFor(/\[私聊 pm-bob\] 机器人: ✓ 改接口 · 已完成/u, 60_000, at);
      const [, looked, wrong, told] = lab.mock.requests.filter((r) => r.script === 'tell');
      assert.match(looked?.lastToolResult ?? '', /<chat>[\s\S]* pm-bob\] SCRIPT:look/);
      assert.match(wrong?.lastToolResult ?? '', /no task #99\. Existing tasks: /);
      assert.match(wrong?.lastUserMessage ?? '', /"is_error":true/, 'the agent can tell that a call failed');
      assert.match(
        told?.lastToolResult ?? '',
        /Handed to #3 \\"改接口\\", which reads it after its current step|Handed to #3 "改接口", which reads it after its current step/,
      );
      assert.match(looked?.raw ?? '', /You are working on a background task/);
      assert.match(looked?.raw ?? '', /<other_tasks>[\s\S]*改接口/);
      assert.doesNotMatch(b.output, /没读到消息/);
      const heard = lab.mock.requests.find(
        (r) => r.raw?.includes('Another task sent you a message') && r.raw.includes(mark),
      );
      assert.match(heard?.raw ?? '', /The requester did not say this[\s\S]*page 改成了 cursor/);
    });
  });
}
