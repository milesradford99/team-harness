// When the model does not support images (D-74), images in tool results are replaced with a note before they reach the
// model. Otherwise most model services would refuse the whole request, and since the image stays in the conversation,
// every later turn of the thread would fail as well. This is only possible after the tool has read the file: images
// without an extension and output in notebooks cannot be recognized before, and the service cannot look at paths in the
// sandbox for it.
import type { PostToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import type { FileReadOutput } from '@anthropic-ai/claude-agent-sdk/sdk-tools';
import { tr } from '../lang/index.ts';

const NOTE =
  '(Team Harness) The current model does not support images, so the content of the image was not given to you. The file itself can be used as usual, for example to move, commit or process it with command-line tools, and pdftotext extracts the text of a PDF. If you need to know what the image shows, ask the requester to describe it in words instead of guessing.';

/** A sentence on the card for the requester. */
export const UNSEEN = tr`The current model does not support images, so the agent cannot see what is in them. Describe them in text if needed.`;

type Output = { image?: unknown; text?: string };
type Cell = { outputs?: Output[] };
type Block = { type?: string };

const isPicture = (b: Block) => b?.type === 'image' || b?.type === 'document';

function read(r: FileReadOutput, filePath: string): FileReadOutput | undefined {
  if (r.type === 'text') return undefined;
  if (r.type !== 'notebook') {
    return { type: 'text', file: { filePath, content: NOTE, numLines: 1, startLine: 1, totalLines: 1 } };
  }
  const cells = r.file.cells as Cell[];
  if (!cells.some((c) => c.outputs?.some((o) => o.image))) return undefined;
  const plain = ({ image, ...o }: Output) => (image ? { ...o, text: [o.text, NOTE].filter(Boolean).join('\n') } : o);
  const without = cells.map((c) => (c.outputs ? { ...c, outputs: c.outputs.map(plain) } : c));
  return { ...r, file: { ...r.file, cells: without } };
}

/** The tool result without images, in the same shape as the original tool's; undefined if there were none. */
export function withoutImages({ tool_name, tool_input, tool_response }: PostToolUseHookInput): unknown {
  if (tool_name === 'Read') {
    return read(tool_response as FileReadOutput, (tool_input as { file_path: string }).file_path);
  }
  // Results of MCP tools are a list of content blocks.
  const blocks = Array.isArray(tool_response) ? (tool_response as Block[]) : [];
  if (!blocks.some(isPicture)) return undefined;
  return blocks.map((b) => (isPicture(b) ? { type: 'text', text: NOTE } : b));
}
