// Splitting and capturing prompts (D-84): who wrote each part, how much it takes, and which request counts. If this is
// wrong, the Prompts page blames the wrong source.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { oursIn, sizeOf, split, total } from './parts.ts';
import { openReceiver } from './receiver.ts';

const names = (groups: ReturnType<typeof split>) =>
  Object.fromEntries(groups.map((g) => [g.name, g.list.map((s) => s.name)]));

it("split by source into groups: built in, ours, the team's, and this turn's", () => {
  const system = [
    { text: 'x-anthropic-billing-header: 1' },
    {
      text: 'You are an agent.\n\n# Environment\n```\n# 代码块里的不算标题\n```\n\n# Answering in the group\n一句话\n\n# Sending files\n一句话',
    },
  ];
  const tool = (name: string) => ({ name, description: '说明', input_schema: {} });
  const messages = [
    { role: 'user', content: '<system-reminder>\nCodebase and user instructions\n规则\n</system-reminder>' },
    { role: 'user', content: '<system-reminder>\n# Memory\n\n记在 /d/s/k/notes/\n</system-reminder>' },
    { role: 'user', content: [{ text: '用户的话' }] },
    {
      role: 'system',
      content:
        'Available agent types\n- a: b\nThe following skills are available\n- dataviz: 图表\n- team-harness-local: 本机',
    },
  ];
  const groups = split({ system, messages, tools: [tool('Bash'), tool('mcp__team__wait'), tool('ask_user')] }, [
    'ask_user',
  ]);
  assert.deepEqual(names(groups), {
    自带的系统提示: ['开头的说明', '环境与型号信息', '记忆的写法', '子智能体清单'],
    自带的工具: ['Bash'],
    自带的技能清单: ['dataviz'],
    角色和工作说明: ['Answering in the group', 'Sending files'],
    另外提供的工具: ['wait', 'ask_user'],
    另外提供的技能: ['team-harness-local'],
    团队内容: ['团队规则 AGENTS.md'],
    本轮内容: ['命令和随附的上下文'],
  });
  assert.ok(groups.every((g) => total(g.list) > 0));
  assert.match(groups[0]?.list[2]?.text ?? '', /^# Memory/);
});

it('Pi puts rules and skills in the system prompt: each goes to its own group and is not counted twice', () => {
  const skill = (name: string) => `<skill>\n<name>${name}</name>\n</skill>`;
  const system = `You are\n\n# Answering in the group\n一句话\n<project_context>\n团队的规则\n</project_context>\n<skills>\n${skill('review')}\n${skill('write-repo-agents-md')}\n</skills>\n<cwd>\n/w\n</cwd>`;
  const groups = split({ system, messages: [] }, []);
  assert.deepEqual(names(groups), {
    自带的系统提示: ['开头的说明', '模型与目录'],
    自带的技能清单: ['review'],
    角色和工作说明: ['Answering in the group'],
    另外提供的技能: ['write-repo-agents-md'],
    团队内容: ['团队规则 AGENTS.md'],
  });
  const all = groups.flatMap((g) => g.list.map((s) => s.text)).join('\n');
  for (const once of ['团队的规则', '<name>review</name>']) assert.equal(all.split(once).length, 2, once);
});

it("ours ends where the agent's own next section starts; without ours it is empty", () => {
  const text = 'You are\n# Answering in the group\n一句话\n<skills>\n- a\n</skills>';
  assert.equal(text.slice(...oursIn(text)), '# Answering in the group\n一句话');
  assert.equal('You are'.slice(...oursIn('You are')), '');
});

it('token estimate: a Chinese character takes more than an English letter', () => {
  assert.equal(sizeOf('a'.repeat(100)), 39);
  assert.equal(sizeOf('中'.repeat(100)), 120);
});

it('the receiver accepts only model requests with tools, gives anything else a stock answer, and refuses to act as a proxy', async () => {
  const receiver = await openReceiver();
  try {
    const post = (path: string, body: object) =>
      fetch(`${receiver.url}${path}`, { method: 'POST', body: JSON.stringify(body) });
    const side = { system: '起标题', messages: [] };
    assert.equal((await post('/v1/messages', side)).status, 200);
    assert.equal((await post('/v1/messages/count_tokens', { ...side, tools: [{ name: 'Bash' }] })).status, 200);
    const real = { system: '正式', messages: [], tools: [{ name: 'Bash' }] };
    // A real request gets no answer and waits to be closed.
    const hung = post('/v1/messages?beta=true', real).catch(() => 'closed');
    assert.deepEqual(await receiver.first, real);
    receiver.close();
    assert.equal(await hung, 'closed');
  } finally {
    receiver.close();
  }
});
