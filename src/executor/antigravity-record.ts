// Antigravity's transcript: one JSON object per line, each a step. Tool results do not say which call they belong to,
// so they are matched in order.
import { list, obj, type RecordPiece, str } from './record-types.ts';

/** What it was sent is wrapped in a tag, followed by the time and settings it adds itself. */
const REQUEST = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/;

/** The start and end times it puts before a result. */
const TIMES = /^Created At: .*\nCompleted At: .*\n/;

/**
 * The number of the step plus which call it is. If a step calls several tools, the results are the steps that follow.
 */
const callId = (step: number, i: number) => `step-${step + 1 + i}`;

export function readAntigravityLine(line: unknown): RecordPiece[] {
  const o = obj(line);
  const [at, text, step] = [str(o.created_at), str(o.content), Number(o.step_index)];
  if (o.type === 'USER_INPUT') return [{ kind: 'received', at, text: REQUEST.exec(text)?.[1] ?? text }];
  if (o.type === 'PLANNER_RESPONSE') {
    const said: RecordPiece[] = text.trim() ? [{ kind: 'said', at, text }] : [];
    const calls = list(o.tool_calls).map(
      (c, i): RecordPiece => ({ kind: 'tool', at, id: callId(step, i), name: str(c.name), input: obj(c.args) }),
    );
    return [...said, ...calls];
  }
  if (o.source !== 'MODEL' || !text) return [];
  const failed = str(o.status) !== 'DONE' || (typeof o.exit_code === 'number' && o.exit_code !== 0);
  return [{ kind: 'result', at, id: `step-${step}`, text: text.replace(TIMES, ''), error: failed }];
}
