import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { Additions } from './additions.ts';
import { ClaudeInput } from './claude-input.ts';

const bg = (...tasks: { description: string; ambient?: boolean }[]) =>
  ({ type: 'system', subtype: 'background_tasks_changed', tasks }) as unknown as SDKMessage;
const result = { type: 'result' } as SDKMessage;
const speaks = (parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent }) as SDKMessage;

test('background jobs left after the answer: reports which ones it waits for, and takes that back when the agent moves again; subagent messages do not count (D-70)', () => {
  const input = new ClaudeInput('改一下', new Additions());
  const see = (m: SDKMessage) => [...input.watch(m)];
  assert.deepEqual(see(bg({ description: '跑测试' })), [], 'not answered yet, so nothing to report');
  assert.deepEqual(see(result), [{ type: 'background', tasks: ['跑测试'] }]);
  assert.deepEqual(see(speaks('t1')), []);
  assert.deepEqual(see(speaks()), [{ type: 'background', tasks: [] }]);
  assert.deepEqual(see(result), [{ type: 'background', tasks: ['跑测试'] }]);
  assert.deepEqual(see(bg()), [{ type: 'background', tasks: [] }]);
});

test('a monitor that stays on does not count as work: finish after the answer without waiting for it', async () => {
  const input = new ClaudeInput('改一下', new Additions());
  const watched = [bg({ description: '看日志', ambient: true }), result].flatMap((m) => [...input.watch(m)]);
  assert.deepEqual(watched, []);
  const sent = [];
  for await (const m of input.messages()) sent.push(m);
  assert.equal(sent.length, 1, 'only the opening message, and then it ends');
});
