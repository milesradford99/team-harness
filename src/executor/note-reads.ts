// Which notes the agent looked at in this turn, judged by note file names in the parameters of its tool calls. The
// service credits them at the end of the answer (D-52). Writing a note does not count. Written another way it may go
// unnoticed, which only costs a credit.
import { basename } from 'node:path';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';

const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** Adds the notes mentioned in a call's parameters to seen. */
export function noteReads(tool: string, args: unknown, notes: readonly string[], seen: Set<string>) {
  if (WRITES.has(tool)) return;
  const text = JSON.stringify(args ?? {});
  // Only the file name counts: it may change into the folder before reading.
  for (const n of notes) if (text.includes(basename(n))) seen.add(n);
}

/** notes are the names of the note files placed when the thread started; those it looked at are added to seen. */
export function trackNoteReads(input: HookInput, notes: readonly string[], seen: Set<string>) {
  if (input.hook_event_name === 'PostToolUse') noteReads(input.tool_name, input.tool_input, notes, seen);
}
