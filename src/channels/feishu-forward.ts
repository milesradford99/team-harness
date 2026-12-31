// Merged forwards (D-74): the message itself is only a fixed sentence. Its content is looked up by message id, which
// returns the message and everything in it.
// API: https://open.feishu.cn/document/server-docs/im-v1/message/get . Feishu does not allow downloading the images and
// files inside, so they are only placeholders.
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import type { ApiMessage, FeishuApi } from './feishu-api.ts';

export const FORWARD = 'merge_forward';

/**
 * How many to expand in one history (newest first), how many messages from each, how many characters in total, and how
 * long to wait overall.
 */
const MAX_FORWARDS = 5;
const MAX_ITEMS = 50;
const MAX_TOTAL = 20_000;
const WAIT_MS = 5000;

/** The text of a message, and who said it. */
export type Say = (m: ApiMessage) => Promise<{ name: string; text: string }>;

const indent = (text: string) => text.replaceAll('\n', '\n  ');

/** Expands one: one line per message with its sender; forwards inside a forward are indented. */
async function expand(items: ApiMessage[], id: string, say: Say): Promise<string> {
  const inside = Map.groupBy(
    items.filter((m) => m.message_id !== id),
    (m) => m.upper_message_id ?? id,
  );
  let left = MAX_ITEMS;
  const list = async (of: string): Promise<string[]> => {
    const lines: string[] = [];
    // Removed once taken, so that a loop in the nesting cannot go on forever.
    const children = inside.get(of) ?? [];
    inside.delete(of);
    for (const m of children) {
      if (left-- <= 0) break;
      const { name, text } = await say(m);
      const deeper = m.msg_type === FORWARD ? await list(m.message_id) : [];
      lines.push(indent([tr`${name}: ${text}`, ...deeper].join('\n')));
    }
    return lines;
  };
  const lines = await list(id);
  const missing = items.length - 1 - MAX_ITEMS;
  return indent([tr`[merged forward]`, ...lines, ...(missing > 0 ? [tr`(${missing} more not shown)`] : [])].join('\n'));
}

/**
 * Replaces merged forwards in the history with their content: message id → text. Those that cannot be read are missing,
 * and the caller keeps the placeholder.
 */
export async function forwards(
  api: FeishuApi,
  messages: ApiMessage[],
  say: Say,
  warn: (msg: string) => void,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = messages.filter((m) => m.msg_type === FORWARD && !m.deleted).map((m) => m.message_id);
  if (!ids.length) return out;
  const got = new Map<string, string>();
  const newest = ids.reverse().slice(0, MAX_FORWARDS);
  const fetching = newest.map(async (id) => {
    try {
      got.set(id, await expand(await api.message(id), id, say));
    } catch (e) {
      warn(tr`Cannot read the merged forward: ${(e as Error).message}`);
    }
  });
  await Promise.race([Promise.all(fetching), delay(WAIT_MS, undefined, { ref: false })]);
  let left = MAX_TOTAL;
  for (const id of newest) {
    const text = got.get(id);
    if (!text || left <= 0) continue;
    out.set(
      id,
      text.length > left ? tr`${text.slice(0, left)}… (${text.length - left} more characters not shown)` : text,
    );
    left -= text.length;
  }
  return out;
}
