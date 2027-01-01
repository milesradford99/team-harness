// How long the conversation is: the last request of the main agent, not a total (D-130).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { sentIn } from './claude-messages.ts';
import { lastContext, noteContext } from './context-size.ts';

const answer = (usage: Record<string, number | null>, parent: string | null = null) =>
  ({ type: 'assistant', parent_tool_use_id: parent, message: { usage } }) as unknown as SDKMessage;

it('keeps the size of the last request, cached or not; subagents and messages without usage do not count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'th-context-'));
  try {
    const p = { context: join(dir, 'context.json') };
    assert.equal(lastContext(p), undefined);
    const usage = { input_tokens: 10, cache_read_input_tokens: 300, cache_creation_input_tokens: 5 };
    noteContext(p, sentIn(answer({ ...usage, input_tokens: 900 })));
    noteContext(p, sentIn(answer(usage)));
    noteContext(p, sentIn(answer({ ...usage, input_tokens: 7 }, 'toolu_1')));
    noteContext(
      p,
      sentIn(answer({ input_tokens: 0, cache_read_input_tokens: null, cache_creation_input_tokens: null })),
    );
    noteContext(p, sentIn({ type: 'system' } as unknown as SDKMessage));
    const last = lastContext(p);
    assert.equal(last?.tokens, 315);
    assert.ok(Date.now() - (last?.at ?? 0) < 60_000);
    writeFileSync(p.context, '{');
    assert.equal(lastContext(p), undefined, 'broken: not known, so it does not ask');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
