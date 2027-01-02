// The messages of Pi's RPC mode that the driver uses.
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: { total?: number };
}
export interface Message {
  role: string;
  content: { type: string; text?: string }[] | string;
  stopReason?: string;
  errorMessage?: string;
  usage?: Usage;
  provider?: string;
  model?: string;
}
/** The messages of RPC mode used here (json.md and rpc-extension-ui.md in the Pi docs). */
export type PiEvent =
  | { type: 'message_start' | 'message_end'; message: Message }
  | { type: 'message_update'; assistantMessageEvent: { type: string; delta?: string } }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | {
      type: 'tool_execution_end';
      toolCallId: string;
      isError?: boolean;
      result?: { content?: { type: string; text?: string }[]; details?: { imageUnsupportedByModel?: string } };
    }
  | { type: 'extension_ui_request'; id: string; method: string; title?: string }
  | { type: 'response'; command: string; success: boolean; error?: string }
  | { type: 'agent_settled' };
