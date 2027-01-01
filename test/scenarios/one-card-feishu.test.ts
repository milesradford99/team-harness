// Acceptance (D-61): the real brain with a local Feishu mock; the person who asks sees a single card in the thread from
// start to finish.
// - progress says what the agent is doing, the answer comes bit by bit, and when done the first line is the conclusion
//   and the progress is folded; commands, paths and tool names never appear.
// - Stop halfway: processes in the sandbox stop too (INV-09), and it can carry on.
// - the model fails: one plain sentence on the card, with the technical reason only in the brain's log; when the person
//   who asked retries, it finishes on the same card.
// - a group that is not enabled: an admin is asked privately, and once enabled the earlier question is answered without
//   another @ (INV-04).
// Approval is in feishu.test.ts and notes are in notes-loop.test.ts. Neither the real Feishu nor real model quota is
// used.
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { type Options, query } from '@anthropic-ai/claude-agent-sdk';
import { type BrainProcess, until } from '../support/brain.ts';
import { bash, Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';

const CHAT = 'oc_order_team';
const PEOPLE: [string, string][] = [
  ['ou_pm', '小王'],
  ['ou_dev', '老李'],
  ['ou_ops', '张姐'],
];
const lab = new Lab();
let feishu: MockFeishu;
let brain: BrainProcess;

const ANSWER = `分页少算了一条
原因在列表接口：每页取的是「第几页乘以条数」，但最后一条被当成下一页的开头排除掉了，所以每页都少最后一条。
只影响订单列表，导出不受影响。把结束位置加一就好，需要的话我可以直接改。`;
/** Which tools this request gave the model, including those listed by name and loaded when used. */
function toolsIn(raw: string): string[] {
  const { tools } = JSON.parse(raw) as { tools: { name: string }[] };
  const later =
    /are now available via ToolSearch.*?before calling them:\\n(.*?)\\n\\n/s.exec(raw)?.[1]?.split('\\n') ?? [];
  return [...new Set([...tools.map((t) => t.name), ...later])].sort();
}

/** Sends an @ to the brain; returns the thread and the message ID of its card. */
async function ask(user: string, text: string, chat = CHAT) {
  const topic = feishu.say({ chat, user, text, mention: true }).message.thread_id as string;
  await until(() => feishu.botTexts(topic).length > 0, 30_000, 'a card right away');
  const id = feishu.thread(topic).at(-1)?.message_id as string;
  return { topic, id, card: () => feishu.readable(topic)[0] as string };
}

/** There is only this card in the thread, and nothing in it that people cannot understand. */
function onlyCard(topic: string) {
  const all = feishu.readable(topic);
  assert.equal(all.length, 1, `only one card in the thread:\n${all.join('\n---\n')}`);
  assert.doesNotMatch(all[0] as string, /本轮|第 \d+ 轮出错|会话|沙箱|TodoWrite|Bash|\/home|\/tmp|runner|SCRIPT-/);
}

const running = (cmd: string) => {
  try {
    return execFileSync('pgrep', ['-f', cmd], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

before(async () => {
  await lab.start('pgrep');
  feishu = await MockFeishu.start();
  feishu.members.set(CHAT, PEOPLE);
  feishu.members.set('oc_new', PEOPLE);
  Object.assign(lab.scripts, {
    explain: [
      { tool: 'Bash', input: { command: 'sleep 2; cat /tmp/nothing-here; true', description: '看列表接口怎么分页' } },
      { tool: 'Bash', input: { command: 'sleep 2; npm test; true', description: 'check' } },
      { text: ANSWER, ms: 5000 },
    ],
    slow: bash('sleep 87.6543; echo 不该看到', '查完了'),
    broken: [{ fail: 400 }],
  });
  const dataDir = lab.dir('d-');
  writeSecrets(dataDir, { feishu: APP_SECRET });
  setupAccess(dataDir, [], ['admin add feishu:on_ops', `open feishu:${CHAT}`]);
  brain = lab.brain({ dataDir, settings: { feishu: { appId: APP_ID, domain: feishu.url } } });
  await until(() => feishu.connections === 1, 30_000, 'the brain opens the Feishu long connection');
});

after(async () => {
  feishu?.close();
  await lab.close();
});

describe('one card for one question', { timeout: 300_000 }, () => {
  it('progress says what the agent is doing and the answer comes bit by bit; when done, the conclusion is on top and the progress is folded', async () => {
    const { topic, card } = await ask('ou_pm', '订单列表为什么少一条 SCRIPT:explain');
    await until(() => card().startsWith('【green】'), 90_000, 'done');
    const [shown] = [...feishu.cards.values()];
    const log = shown?.log ?? [];
    assert.ok(
      log.some((x) =>
        /✓ (?:\d{2}-\d{2} )?\d{2}:\d{2} 看列表接口怎么分页\\n● (?:\d{2}-\d{2} )?\d{2}:\d{2} 运行测试/.test(x),
      ),
      'the current step is visible meanwhile',
    );
    const partial = log.filter((x) => x.includes('原因在列表接口') && !x.includes('需要的话'));
    assert.ok(partial.length > 0, `the answer comes bit by bit: ${log.length} updates`);
    const [head, ...body] = card().split('\n');
    assert.equal(head, '【green】分页少算了一条');
    assert.match(body.join('\n'), /^原因在列表接口/);
    assert.match(card(), /执行过程（2 步，用时 \d+ 秒/);
    assert.match(
      card(),
      /✓ (?:\d{2}-\d{2} )?\d{2}:\d{2} 看列表接口怎么分页\n✓ (?:\d{2}-\d{2} )?\d{2}:\d{2} 运行测试/,
      'when a command has no Chinese description, says what it is doing from the command',
    );
    onlyCard(topic);
  });

  it('only necessary changes to the agent: compared with the original Claude Code, its tools lack only a few with stated reasons (D-30, D-61, D-111), and add those for asking (D-63), reading chat history (D-51, D-69), waiting (D-70), creating local projects (D-87) and scheduled tasks (D-101)', async () => {
    const ours = lab.mock.requests.find((r) => r.script === 'explain')?.raw ?? '';
    const cwd = lab.dir('d-plain-');
    const from = lab.mock.requests.length;
    const env = {
      PATH: process.env.PATH,
      HOME: cwd,
      ANTHROPIC_BASE_URL: lab.modelUrl,
      ANTHROPIC_API_KEY: 'x',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    const { model } = JSON.parse(ours) as { model: string };
    const options: Options = { cwd, env, model, settingSources: [], permissionMode: 'bypassPermissions' };
    options.allowDangerouslySkipPermissions = true;
    for await (const _ of query({ prompt: '原样跑一轮', options }));
    const plain = lab.mock.requests.slice(from).find((r) => r.raw?.includes('原样跑一轮') && r.raw.includes('"Bash"'));
    const all = toolsIn(plain?.raw ?? '');
    assert.ok(all.includes('ToolSearch') && all.includes('WebFetch'), `the original tools: ${all}`);
    // Add new necessary changes here, and state the reason in a decision.
    const off = ['CronCreate', 'ScheduleWakeup', 'Workflow', 'ReportFindings', 'ListAgents'];
    assert.deepEqual(
      toolsIn(ours),
      [
        ...all.filter((t) => !off.includes(t)),
        'AskUserQuestion',
        'mcp__team__change_schedule',
        'mcp__team__create_project',
        'mcp__team__list_schedules',
        'mcp__team__read_chat',
        'mcp__team__schedule_task',
        'mcp__team__wait',
      ].sort(),
    );
  });

  it('INV-09: Stop halfway also stops the processes in the sandbox; the card says who clicked, and it can carry on', async () => {
    const { topic, id, card } = await ask('ou_pm', '全部查一遍 SCRIPT:slow');
    await until(() => running('^sleep 87.6543') !== '', 60_000, 'running in the sandbox');
    await feishu.clickButton('ou_dev', id, 'stop');
    await until(() => /已停止/.test(card()), 20_000, 'the card says it stopped');
    assert.match(card(), /由 老李 停止。/);
    assert.match(card(), /\[继续\]/);
    await until(() => running('^sleep 87.6543') === '', 10_000, 'processes in the sandbox are gone');
    onlyCard(topic);
  });

  it('the model fails: one plain sentence, with the technical reason only in the log; a retry finishes on the same card', async () => {
    const { topic, id, card } = await ask('ou_pm', '再看看 SCRIPT:broken');
    await until(() => card().startsWith('【red】'), 60_000, 'the card says it failed');
    assert.match(card(), /\[重试\]/);
    assert.doesNotMatch(card(), /mock-raw-error|400|API/);
    assert.match(brain.errors, /mock-raw-error/, 'the reason is in the log');
    onlyCard(topic);
    assert.match(await feishu.clickButton('ou_dev', id, 'retry'), /仅 小王 可以操作/);
    lab.scripts.broken = [{ text: '看过了，没有问题。' }];
    await feishu.clickButton('ou_pm', id, 'retry');
    await until(() => card().startsWith('【green】'), 60_000, 'done');
    assert.match(card(), /看过了，没有问题/);
    onlyCard(topic);
  });

  it('INV-04: for a group that is not enabled, an admin is asked privately; once enabled, the earlier question is answered automatically on the same card', async () => {
    const { topic, card } = await ask('ou_pm', '这里能用吗', 'oc_new');
    await until(() => /等待张姐处理|等待 张姐 处理/.test(card()), 30_000, 'shows who it waits for');
    const dm = () => feishu.dm('ou_ops').at(-1)?.message_id as string;
    await until(() => !!dm(), 10_000, 'an admin got a private message');
    await feishu.clickButton('ou_ops', dm(), 'open');
    await until(() => card().startsWith('【green】'), 60_000, 'answered automatically');
    assert.match(card(), /收到「/);
    onlyCard(topic);
  });
});
