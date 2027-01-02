// Which pushed messages are reported as posted in a group's main chat (D-135). Other bots' messages only arrive if the app
// has im:message.group_msg.include_bot:read, and the app never gets its own.
import type { Posted } from '../contracts/index.ts';
import type { ReceiveEvent } from './feishu-events.ts';
import { parseContent } from './feishu-format.ts';

/**
 * A new message of the main chat that is not a command, for D-135; undefined for any other. A card in an event may come
 * without its text, so it is not passed on.
 */
export function postedOf({ message: m, sender }: ReceiveEvent, botOpenId: string, bot?: string): Posted | undefined {
  // Replies have a root; in a topic group the first message of a topic has none.
  if (m.chat_type === 'p2p' || m.root_id) return undefined;
  const { text, mentionsBrain } = parseContent(m.message_type, m.content, m.mentions, botOpenId);
  if (sender?.sender_type === 'user' && mentionsBrain) return undefined;
  const thread = { space: m.chat_id, thread: '', ...(bot ? { bot } : {}) };
  return { id: m.message_id, thread, ...(m.message_type === 'interactive' ? {} : { text }) };
}
