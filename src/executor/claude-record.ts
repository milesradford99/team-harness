// Claude Code's transcript: one JSON object per line. Messages, tool results and added context each have their own
// lines, along with many for internal bookkeeping; anything unknown is skipped.

import { tr } from '../lang/index.ts';
import { blocks, type Json, list, obj, type RecordPiece, str, textOf } from './record-types.ts';

/** What to call context that is added automatically; whatever is not listed is "Additional information". */
const TITLES: Record<string, string> = {
  prompt_snapshot: tr`System prompt`,
  instructions: tr`Project rules`,
  environment: tr`Runtime environment`,
  context_sections: tr`How to write memories`,
  model: tr`Model`,
  date: tr`Date`,
  skill_listing: tr`List of skills`,
  agent_listing_delta: tr`List of subagents`,
  deferred_tools_delta: tr`List of tools`,
  hook_additional_context: tr`Block reasons and hints`,
};

const plain = (text: string) => text.replace(/^\s*<system-reminder>\n?|\n?<\/system-reminder>\s*$/g, '').trim();

function attachment(o: Json, at: string): RecordPiece[] {
  const a = obj(o.attachment);
  const type = str(a.type);
  // Messages added along the way (D-70).
  if (type === 'queued_command') {
    return [{ kind: 'received', at, text: textOf(a.prompt) }];
  }
  const text =
    type === 'prompt_snapshot'
      ? (Array.isArray(a.systemPrompt) ? a.systemPrompt : [a.systemPrompt]).map(str).join('\n\n').trim()
      : list(o.rendered)
          .map((r) => plain(textOf(r.content)))
          .join('\n\n');
  return text ? [{ kind: 'background', at, title: TITLES[type] ?? tr`Additional information`, text }] : [];
}

function user(o: Json, at: string): RecordPiece[] {
  const { content } = obj(o.message);
  const results = blocks(content).filter((b) => b.type === 'tool_result');
  if (results.length) {
    const child = str(obj(o.toolUseResult).agentId);
    return results.map((b) => ({
      kind: 'result',
      at,
      id: str(b.tool_use_id),
      text: textOf(b.content),
      error: b.is_error === true,
      ...(child ? { child } : {}),
    }));
  }
  const text = textOf(content);
  if (!text) return [];
  if (o.isCompactSummary) return [{ kind: 'summary', at, text }];
  if (text.startsWith('[Request interrupted by user'))
    return [{ kind: 'background', at, title: tr`Execution interrupted`, text }];
  if (o.isMeta) return [{ kind: 'background', at, title: tr`Additional information`, text: plain(text) }];
  return [{ kind: 'received', at, text }];
}

function assistant(o: Json, at: string): RecordPiece[] {
  const { model, content } = obj(o.message);
  // A placeholder that Claude Code adds, not something the model said. Errors of the model service look the same and
  // have to be kept.
  if (model === '<synthetic>' && !o.isApiErrorMessage) return [];
  return blocks(content).flatMap((b): RecordPiece[] => {
    const type = str(b.type);
    if (type === 'text') return str(b.text).trim() ? [{ kind: 'said', at, text: str(b.text) }] : [];
    if (type === 'thinking') return str(b.thinking).trim() ? [{ kind: 'thought', at, text: str(b.thinking) }] : [];
    // Tools run by the model service (web search) have their results in its own message too.
    if (type === 'tool_use' || type === 'server_tool_use')
      return [{ kind: 'tool', at, id: str(b.id), name: str(b.name), input: obj(b.input) }];
    if (type.endsWith('_tool_result')) {
      const found = list(b.content).map((r) => [str(r.title), str(r.url)].filter(Boolean).join('\n'));
      const error = str(obj(b.content).error_code);
      return [{ kind: 'result', at, id: str(b.tool_use_id), text: error || found.join('\n\n'), error: !!error }];
    }
    return [];
  });
}

export function readClaudeLine(line: unknown): RecordPiece[] {
  const o = obj(line);
  const at = str(o.timestamp);
  const read = { attachment, user, assistant }[str(o.type)];
  const got = read?.(o, at) ?? [];
  return o.isSidechain ? got.map((p) => ({ ...p, inner: true })) : got;
}
