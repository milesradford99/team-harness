// When a task is drafted that waits for messages (D-135): whose messages, and which recent ones would have started it.
// The sender is taken from a message that was really posted, never from what the agent says (INV-15).
import type { ChannelAdapter, HistoryMessage, ThreadRef } from '../contracts/index.ts';
import { firstLine } from './headline.ts';
import { hasWord, type Trigger } from './schedule-time.ts';

/** Without a number from the requester. A trading day of 4 hours has room for 16 runs 15 minutes apart. */
const DAILY = 20;
/** More than one every 15 minutes never happens anyway. */
const MOST = 96;
const SAMPLES = 3;
const QUOTE = 'Ask the user to quote one of those messages in the main chat and say again what should happen.';

export interface Asked {
  /** One per line. */
  words: string | undefined;
  daily: number | undefined;
}

export interface Source {
  trigger: Trigger;
  /** The newest recent messages it would have run for. */
  samples: string[];
}

export async function sourceOf(
  channel: Pick<ChannelAdapter, 'earlier'>,
  chat: ThreadRef,
  asked: Asked,
  quoted: HistoryMessage | undefined,
  old: Trigger | undefined,
): Promise<Source> {
  if (chat.private)
    throw new Error('Only messages posted in a group can start a task. Ask the user to set it up there.');
  const given = asked.words?.split('\n').flatMap((w) => w.trim() || []);
  const words = given?.length ? [...new Set(given)] : old?.words;
  if (!words) throw new Error('words is missing: give the words to look for, one per line.');
  const max = asked.daily ?? old?.max ?? DAILY;
  if (!Number.isInteger(max) || max < 1 || max > MOST)
    throw new Error(`daily must be a whole number from 1 to ${MOST}.`);
  const page = await channel.earlier({ ...chat, thread: '' }, Date.now() + 1000).catch((e: Error) => e);
  const recent =
    page instanceof Error ? [] : page.messages.filter((m) => !m.mentionsBrain && hasWord({ words }, m.text));
  const from = (quoted && senderOf(quoted, words)) ?? old?.from ?? guess(page, recent);
  const samples = recent.filter((m) => m.from === from.id).flatMap((m) => firstLine(m.text) ?? []);
  return { trigger: { from, words, max }, samples: samples.slice(-SAMPLES).reverse() };
}

/** A card of this bot has no sender here: quoting the confirmation card to change something else is fine. */
function senderOf(m: HistoryMessage, words: string[]): Trigger['from'] | undefined {
  if (!m.from) return undefined;
  if (!hasWord({ words }, m.text))
    throw new Error('The quoted message has none of the words. Choose words that are in it, exactly as written there.');
  return { id: m.from, name: m.sender.name };
}

function guess(page: unknown, recent: HistoryMessage[]): Trigger['from'] {
  if (page instanceof Error) throw new Error(`${page.message}. ${QUOTE}`);
  const all = new Map(recent.flatMap((m) => (m.from ? [[m.from, m.sender.name] as const] : [])));
  const [[id, name] = []] = all;
  if (!id || !name)
    throw new Error(`No recent message in this chat has one of the words, so the sender is unknown. ${QUOTE}`);
  if (all.size > 1)
    throw new Error(`Several people or bots wrote these words: ${[...all.values()].join(', ')}. ${QUOTE}`);
  return { id, name };
}
