// When the agent makes its own task list, the card uses it (D-61). Claude Code offers different list tools by model;
// the messages here come from real 2.1.353 output.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { readMessage } from './claude-messages.ts';
import { Progress } from './progress.ts';

const call = (id: string, name: string, input: object) =>
  ({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_use', id, name, input }] },
  }) as unknown as SDKMessage;
const result = (id: string, output: object) =>
  ({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    tool_use_result: output,
  }) as unknown as SDKMessage;
const last = (messages: SDKMessage[]) => {
  const p = new Progress();
  return messages.flatMap((m) => readMessage(p, m)).at(-1);
};

test('TaskCreate and TaskUpdate: the number is in the result, and deleted items are not shown', () => {
  const shown = last([
    call('a', 'TaskCreate', { subject: '看代码', description: '', activeForm: '正在看代码' }),
    result('a', { task: { id: '1', subject: '看代码' } }),
    call('b', 'TaskCreate', { subject: '跑测试', description: '' }),
    result('b', { task: { id: '2', subject: '跑测试' } }),
    call('c', 'TaskCreate', { subject: '不做了', description: '' }),
    result('c', { task: { id: '3', subject: '不做了' } }),
    call('d', 'TaskUpdate', { taskId: '3', status: 'deleted' }),
    call('e', 'TaskUpdate', { taskId: '1', status: 'in_progress' }),
    call('f', 'Bash', { command: 'cat a.ts', description: 'Read file' }),
  ]);
  const steps = [
    { text: '看代码', state: 'doing' },
    { text: '跑测试', state: 'todo' },
  ];
  assert.deepEqual(shown, { type: 'progress', now: '正在看代码', steps });
});

test('TodoWrite: gives the whole list every time', () => {
  const todos = [
    { content: '看代码', activeForm: '正在看代码', status: 'completed' },
    { content: '跑测试', activeForm: '正在跑测试', status: 'in_progress' },
  ];
  const steps = [
    { text: '看代码', state: 'done' },
    { text: '跑测试', state: 'doing' },
  ];
  assert.deepEqual(last([call('a', 'TodoWrite', { todos })]), { type: 'progress', now: '正在跑测试', steps });
});

test('without a list: describes what it is doing, and looking for tools is not a step', () => {
  const shown = last([
    call('a', 'ToolSearch', { query: 'select:WebFetch' }),
    call('b', 'Bash', { command: 'cd x && git status && cat a.ts', description: 'Read code' }),
    call('c', 'Bash', { command: 'git commit -qm x && git push origin fix', description: 'Push' }),
  ]);
  const steps = [
    { text: '阅读代码', state: 'done' },
    { text: '推送代码', state: 'doing' },
  ];
  assert.deepEqual(shown, { type: 'progress', now: '推送代码', steps });
});

test('says it is waiting for a background command, not reading code (D-61)', () => {
  const now = (name: string, input: object) => {
    const shown = last([call('a', name, input)]);
    return shown?.type === 'progress' ? shown.now : undefined;
  };
  const loop = `timeout 590 bash -c 'until grep -q "^exit " full.log; do sleep 5; done'; tail -4 full.log`;
  assert.equal(now('Bash', { command: loop }), '等待命令完成');
  assert.equal(
    now('Bash', { command: 'sleep 500; grep -c ok full.log', description: 'Check test log' }),
    '等待命令完成',
  );
  assert.equal(now('TaskOutput', { task_id: 'b1' }), '等待命令完成');
  assert.equal(now('Bash', { command: 'grep -rn sleep src' }), '阅读代码');
});

test('the English interface still recognizes outages of the line, and shows steps described in English', () => {
  const at = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  const code = `
    import { LineError } from ${at('../gateway/line.ts')};
    import { outageOf, plainError, Progress } from ${at('./progress.ts')};
    const said = plainError(500, 'API Error: 502 {"message":"' + new LineError('no answer').message + '"}');
    const input = { command: 'npm test', description: 'Check v1.2 of the payments service and its ledger. Then push' };
    const [step] = new Progress().calls([{ id: '1', name: 'Bash', input }]);
    console.log([said, outageOf(said), step.now].join('\\n'));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { ...process.env, TEAM_HARNESS_LANGUAGE: 'en' },
  });
  assert.equal(
    r.stdout,
    'The network line is down: no answer\nline\nCheck v1.2 of the payments service and its ledger\n',
    r.stderr,
  );
});

test('the answer written before asking goes with the questions, unless work was done in between (D-132)', () => {
  const ask = call('q', 'AskUserQuestion', { questions: [] });
  const text = (words: string) =>
    ({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: words } },
    }) as unknown as SDKMessage;
  const fresh = { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } } as never;
  const replied = (messages: SDKMessage[]) => {
    const p = new Progress();
    for (const m of messages) readMessage(p, m);
    return p.asked([], []).flatMap((e) => (e.type === 'reply' ? [e.text] : []));
  };
  assert.deepEqual(replied([text('原因找到了。'), ask]), ['原因找到了。']);
  const plan = call('t', 'TodoWrite', { todos: [] });
  const look = call('s', 'ToolSearch', { query: 'select:AskUserQuestion' });
  assert.deepEqual(replied([text('原因找到了。'), plan, fresh, look, fresh, ask]), ['原因找到了。']);
  const work = call('b', 'Bash', { command: 'ls' });
  assert.deepEqual(replied([text('先看看。'), work, fresh, ask]), []);
  assert.deepEqual(replied([text('先看看。'), work, fresh, text('看完了。'), ask]), ['看完了。']);

  const held = (messages: SDKMessage[]) => {
    const p = new Progress();
    for (const m of messages) readMessage(p, m);
    return [p.hold([]), p.hold([])].map(Boolean);
  };
  assert.deepEqual(held([text('先看看。'), work, fresh, ask]), [true, false], 'kept once until the answer is there');
  assert.deepEqual(held([work, fresh, text('看完了。'), ask]), [false, false]);
  assert.deepEqual(held([ask]), [false, false], 'nothing done yet, so there is nothing to answer');
});

test("D-136: a call that did not work is reported; only the service's own tools are quoted, and asking a question is not a failure", () => {
  const p = new Progress();
  const fail = (id: string, name: string, content: unknown) => {
    readMessage(p, call(id, name, {}));
    const m = { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content }] };
    return readMessage(p, { type: 'user', parent_tool_use_id: null, message: m } as unknown as SDKMessage);
  };
  assert.deepEqual(fail('a', 'Bash', 'cat: /home/dev/key: denied'), [{ type: 'toolFailed', tool: 'Bash' }]);
  assert.deepEqual(fail('b', 'mcp__team__wait', [{ type: 'text', text: 'Failed: no such PR' }]), [
    { type: 'toolFailed', tool: 'mcp__team__wait', said: 'Failed: no such PR' },
  ]);
  assert.deepEqual(fail('c', 'AskUserQuestion', 'sent'), []);
});
