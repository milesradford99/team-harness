// Reading a session record line by line. What the real Claude Code writes and what the page shows are in the scenario
// test session-record.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readClaudeLine } from './claude-record.ts';

const says = (content: object[], more: object = {}) =>
  readClaudeLine({ type: 'assistant', timestamp: 't', message: { content }, ...more });

it("reads messages, thinking, local tools and the model service's own tools; skips empty and unknown entries", () => {
  assert.deepEqual(says([{ type: 'text', text: '好' }]), [{ kind: 'said', at: 't', text: '好' }]);
  assert.deepEqual(says([{ type: 'thinking', thinking: '想' }]), [{ kind: 'thought', at: 't', text: '想' }]);
  for (const type of ['tool_use', 'server_tool_use'])
    assert.deepEqual(says([{ type, id: '1', name: 'Bash', input: { command: 'ls' } }]), [
      { kind: 'tool', at: 't', id: '1', name: 'Bash', input: { command: 'ls' } },
    ]);
  assert.deepEqual(says([{ type: 'text', text: ' ' }, { type: 'thinking' }, { type: 'image' }]), []);
});

it('web search results show title and URL, failures show the reason; subagent messages are marked', () => {
  const search = (content: unknown) => says([{ type: 'web_search_tool_result', tool_use_id: '1', content }]);
  const result = { kind: 'result', at: 't', id: '1' };
  assert.deepEqual(search([{ title: '文档', url: 'https://a.test' }]), [
    { ...result, text: '文档\nhttps://a.test', error: false },
  ]);
  assert.deepEqual(search({ error_code: 'max_uses' }), [{ ...result, text: 'max_uses', error: true }]);
  assert.deepEqual(says([{ type: 'text', text: '好' }], { isSidechain: true }), [
    { kind: 'said', at: 't', text: '好', inner: true },
  ]);
});

it('placeholders Claude Code adds are not its words; service errors are kept', () => {
  const message = { model: '<synthetic>', content: [{ type: 'text', text: '额度已用完' }] };
  assert.deepEqual(says([], { message }), []);
  assert.equal(says([], { message, isApiErrorMessage: true }).length, 1);
});
