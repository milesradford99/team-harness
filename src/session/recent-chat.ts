// The chat given to a new session of the front and to tasks has a total length limit (D-111). Only used where read_chat
// exists: the agent looks up what was left out.
import type { HistoryMessage } from '../contracts/index.ts';
import { clip } from './context.ts';
import type { Brief } from './records.ts';

/**
 * How many characters of the bot's older answers are kept: the first line is the conclusion, enough to see what it was
 * about.
 */
const MAX_OLD_ANSWER = 300;
/**
 * How many characters in total, about 4,000 tokens: however long the chat is, it will not take up most of a new
 * session. The usual 20 messages are about 3,000 characters and never reach it.
 */
const MAX_ALL = 6000;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters, use read_chat to see them)` : text;

/**
 * What people said is unchanged. The bot's latest answer is kept in full, since people often reply to it; of older ones
 * only the beginning.
 * Beyond the total, the oldest are dropped first; dropped is how many. If the latest answer itself does not fit, it is
 * cut to the space that is left.
 */
export function recentChat(chat: HistoryMessage[]): { chat: HistoryMessage[]; dropped: number } {
  const newest = chat.findLastIndex((m) => m.fromBrain);
  const kept: HistoryMessage[] = [];
  let room = MAX_ALL;
  for (const [i, m] of [...chat.entries()].reverse()) {
    const most = i === newest ? Math.max(room, MAX_OLD_ANSWER) : MAX_OLD_ANSWER;
    const text = m.fromBrain ? cut(m.text, most) : clip(m);
    if (i !== newest && text.length > room) break;
    room -= text.length;
    kept.unshift({ ...m, text, clipped: true });
  }
  return { chat: kept, dropped: chat.length - kept.length };
}

/**
 * If it can page back, the chat has a total length limit and says from which moment to page back; if not, everything is
 * given and nothing is said about it.
 */
export function shortBrief({ earlier, ...given }: Brief, looksBack: boolean): Brief {
  if (!looksBack || !given.chat) return given;
  const { chat, dropped } = recentChat(given.chat);
  const from = dropped ? (chat[0]?.at ?? 0) : earlier;
  return { ...given, chat, ...(from === undefined ? {} : { earlier: from }) };
}
