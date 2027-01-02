// Turns the Agent SDK's messages into the few events progress.ts knows. Messages of subagents are ignored.
import type { SDKMessage, SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TurnEvent } from '../contracts/index.ts';
import type { Sent } from './context-size.ts';
import type { Progress, ToolCall } from './progress.ts';

function stream(progress: Progress, e: SDKPartialAssistantMessage['event']): TurnEvent[] {
  if (e.type === 'message_start') return progress.message();
  if (e.type === 'content_block_start' && e.content_block.type === 'text') progress.block();
  if (e.type !== 'content_block_delta' || e.delta.type !== 'text_delta') return [];
  return progress.text(e.delta.text);
}

/** What the request behind this message sent. Only for the main agent: subagents have conversations of their own. */
export function sentIn(m: SDKMessage): Sent | undefined {
  if (m.type !== 'assistant' || m.parent_tool_use_id) return undefined;
  const { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: creation } = m.message.usage;
  return { input, cacheRead: read ?? 0, cacheCreation: creation ?? 0 };
}

/** The text of a result: Claude Code gives a string or a list of blocks. */
const saidIn = (content: unknown): string =>
  Array.isArray(content)
    ? content.flatMap((b: { type: string; text?: string }) => (b.type === 'text' ? [b.text ?? ''] : [])).join('\n')
    : String(content ?? '');

export function readMessage(progress: Progress, m: SDKMessage): TurnEvent[] {
  if (m.type === 'stream_event' && !m.parent_tool_use_id) return stream(progress, m.event);
  if (m.type === 'assistant' && !m.parent_tool_use_id) {
    const blocks = m.message.content as (Partial<ToolCall> & { type: string })[];
    const calls = blocks.filter((b) => b.type === 'tool_use');
    return progress.calls(calls.map(({ id = '', name = '', input = {} }) => ({ id, name, input })));
  }
  if (m.type === 'user' && !m.parent_tool_use_id) {
    const blocks = Array.isArray(m.message.content) ? m.message.content : [];
    const results = blocks.filter((b) => b.type === 'tool_result');
    return [
      ...results.flatMap((b) => (b.is_error ? progress.failed(b.tool_use_id, saidIn(b.content)) : [])),
      ...progress.results(
        results.map((b) => b.tool_use_id),
        m.tool_use_result,
      ),
    ];
  }
  return [];
}
