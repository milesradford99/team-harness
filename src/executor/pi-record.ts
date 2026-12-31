// Pi's transcript: one JSON object per line; for the format see docs/session-format.md in Pi.

import { tr } from '../lang/index.ts';
import { blocks, type Json, obj, type RecordPiece, str, textOf } from './record-types.ts';

function message(m: Json, at: string): RecordPiece[] {
  if (m.role === 'user') return [{ kind: 'received', at, text: textOf(m.content) }];
  if (m.role === 'system') {
    const parts = [textOf(m.content), ...Object.values(obj(m.sections)).map(str)];
    const text = parts.filter(Boolean).join('\n\n');
    return text ? [{ kind: 'background', at, title: tr`System prompt`, text }] : [];
  }
  if (m.role === 'toolResult') {
    return [{ kind: 'result', at, id: str(m.toolCallId), text: textOf(m.content), error: m.isError === true }];
  }
  if (m.role !== 'assistant') return [];
  const said = blocks(m.content).flatMap((b): RecordPiece[] => {
    if (b.type === 'text') return str(b.text).trim() ? [{ kind: 'said', at, text: str(b.text) }] : [];
    if (b.type === 'thinking') return str(b.thinking).trim() ? [{ kind: 'thought', at, text: str(b.thinking) }] : [];
    return b.type === 'toolCall'
      ? [{ kind: 'tool', at, id: str(b.id), name: str(b.name), input: obj(b.arguments) }]
      : [];
  });
  const failed = str(m.errorMessage);
  return failed ? [...said, { kind: 'said', at, text: failed }] : said;
}

export function readPiLine(line: unknown): RecordPiece[] {
  const o = obj(line);
  const at = str(o.timestamp);
  if (o.type === 'message') return message(obj(o.message), at);
  if (o.type === 'compaction' || o.type === 'branch_summary') return [{ kind: 'summary', at, text: str(o.summary) }];
  if (o.type !== 'custom_message') return [];
  const text = textOf(o.content);
  return text ? [{ kind: 'background', at, title: tr`Additional information`, text }] : [];
}
