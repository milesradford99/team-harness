// The history of Feishu threads and main chats (D-51, D-69). The API for message history cannot filter threads by time,
// so pages are read from new to old until the cursor.
// The cursor is "create_time|message_id of the latest message" and opaque to the core.
// On the first turn in a thread (no cursor), if the limit is reached, the first message of the thread is added, since
// that is usually where the question is. A main chat without a cursor only takes the latest page.
// All of this waits at most HISTORY_WAIT_MS; after that the turn uses only the message that mentioned the bot instead
// of being held up.
import { setTimeout as delay } from 'node:timers/promises';
import type { EarlierPage, HistoryMessage, HistoryPage, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { ApiMessage, FeishuApi } from './feishu-api.ts';
import { attachmentsOf } from './feishu-files.ts';
import { parseContent } from './feishu-format.ts';
import { forwards } from './feishu-forward.ts';
import { FeishuApiError } from './feishu-http.ts';
import { UNNAMED } from './feishu-names.ts';
import { isPlain } from './feishu-places.ts';

/** How far to go back at most (4 pages); anything older is only reported as left out. */
const HISTORY_LIMIT = 200;
/** A main chat without a cursor only takes this many: old small talk is of no use. */
const RECENT = 50;
/** How long to wait for the quoted message when a message arrives. */
const QUOTE_WAIT_MS = 3000;
/** How long to wait for the history (an overall limit on top of the API's own timeouts and retries). */
const HISTORY_WAIT_MS = 10_000;

export interface HistoryDeps {
  api: FeishuApi;
  appId: string;
  botOpenId: () => string;
  /**
   * People in message history only have an open_id (Feishu gives nothing else). Looks up their name; undefined if
   * unknown.
   */
  name: (chatId: string, openId: string) => Promise<string | undefined>;
  warn: (msg: string) => void;
  /** Whether another app is one of our own bots, and its name (D-88). */
  sibling?: ((appId: string) => string | undefined) | undefined;
}

const cursorOf = (m: ApiMessage) => `${m.create_time}|${m.message_id}`;
const timeOf = (cursor: string | undefined) => Number(cursor?.split('|')[0] ?? 0) || 0;

type Kind = 'thread' | 'chat';

/**
 * Reads from new to old until the cursor or the limit. Returns the messages from old to new, the newest cursor, and
 * whether the limit cut it short.
 */
async function newerThan(api: FeishuApi, kind: Kind, id: string, after: number, limit: number) {
  const items: ApiMessage[] = [];
  let newest: string | undefined;
  let token: string | undefined;
  for (;;) {
    const page = await api.messages(kind, id, 'desc', 50, token);
    newest ??= page.items[0] && cursorOf(page.items[0]);
    for (const m of page.items) {
      if (Number(m.create_time) <= after) return { items: items.reverse(), newest, truncated: false };
      if (items.length >= limit) return { items: items.reverse(), newest, truncated: true };
      items.push(m);
    }
    token = page.next;
    if (!token || items.length >= limit) return { items: items.reverse(), newest, truncated: !!token };
  }
}

/** If the first turn reaches the limit, puts the first message of the thread in front. */
async function withRoot(api: FeishuApi, threadId: string, got: Awaited<ReturnType<typeof newerThan>>) {
  const { items } = await api.messages('thread', threadId, 'asc', 1);
  const root = items[0];
  if (root && !got.items.some((m) => m.message_id === root.message_id)) got.items.unshift(root);
  return got;
}

async function fetchNew(api: FeishuApi, { space, thread }: ThreadRef, cursor: string | undefined) {
  if (!thread) return newerThan(api, 'chat', space, timeOf(cursor), cursor ? HISTORY_LIMIT : RECENT);
  const got = await newerThan(api, 'thread', thread, timeOf(cursor), HISTORY_LIMIT);
  return !cursor && got.truncated ? withRoot(api, thread, got) : got;
}

const robot = (name: string | undefined, id: string) => (name ? tr` "${name}"` : ` ${id}`);

/** Converts platform messages to the channel-independent form, with merged forwards expanded. */
async function readable(d: HistoryDeps, chatId: string, items: ApiMessage[]): Promise<HistoryMessage[]> {
  const say = async (m: ApiMessage) => {
    const { id, sender_type: type } = m.sender;
    const fromBrain = type === 'app' && id === d.appId;
    const parsed = parseContent(m.msg_type, m.body?.content ?? '', m.mentions, d.botOpenId());
    const name = fromBrain
      ? 'Team Harness'
      : type === 'app'
        ? tr`bot${robot(d.sibling?.(id) ?? m.sender.sender_name, id)}`
        : m.sender.sender_name || (await d.name(chatId, id));
    const ours = fromBrain || (type === 'app' && d.sibling?.(id) !== undefined);
    return { ...parsed, fromBrain, name: name ?? UNNAMED, ...(ours || !id ? {} : { from: `${type}:${id}` }) };
  };
  const inside = await forwards(d.api, items, say, d.warn);
  const messages: HistoryMessage[] = [];
  for (const m of items) {
    if (m.deleted) continue;
    const { text, name, fromBrain, mentionsBrain, from } = await say(m);
    const forwarded = inside.get(m.message_id);
    messages.push({
      id: m.message_id,
      sender: { name },
      text: forwarded ?? text,
      clipped: forwarded !== undefined,
      fromBrain,
      ...(m.sender.sender_type === 'app' && !fromBrain ? { fromBot: true } : {}),
      ...(from ? { from } : {}),
      mentionsBrain,
      attachments: attachmentsOf(m.message_id, m.msg_type, m.body?.content ?? ''),
      at: Number(m.create_time),
    });
  }
  return messages;
}

/** Private chats need no mention: everything a person says is a command, just as when it is received. */
async function said(d: HistoryDeps, at: ThreadRef, items: ApiMessage[]): Promise<HistoryMessage[]> {
  const all = await readable(d, at.space, items);
  return at.private ? all.map((m) => ({ ...m, mentionsBrain: !m.fromBrain })) : all;
}

async function inTime<T>(fetching: Promise<T>): Promise<T> {
  // The timer only resolves and never rejects, so that firing after the fetch has finished cannot become an unhandled
  // rejection.
  const timeout = delay(HISTORY_WAIT_MS, 'timeout' as const, { ref: false });
  fetching.catch(() => {}); // Failed after the timeout; it has already been handled as a timeout
  const r = await Promise.race([fetching, timeout]);
  if (r === 'timeout') throw new Error(tr`not finished within ${HISTORY_WAIT_MS / 1000} seconds`);
  return r as T;
}

const readError = (d: HistoryDeps, e: Error): never => {
  d.warn(tr`Cannot read older chat messages: ${e.message}`);
  const denied = e instanceof FeishuApiError && !e.transient;
  throw new Error(
    denied
      ? tr`The bot is not allowed to read this chat history; ask the requester instead`
      : tr`The chat history cannot be read right now; try once more later`,
  );
};

/** How many pages of a thread to scan at most in one earlier() call when skipping messages at or after before. */
const THREAD_SCAN_LIMIT = 20;

/**
 * A page of a main chat or thread before before. Main chats support end_time (in seconds), so one extra second is
 * fetched and trimmed by milliseconds; threads do not support end_time, so pages are walked with page_token.
 */
export async function feishuEarlier(
  d: HistoryDeps,
  at: ThreadRef,
  before: number,
  cursor?: string,
): Promise<EarlierPage> {
  if (!at.thread) {
    const end = Math.floor(before / 1000) + 1;
    const page = await inTime(d.api.messages('chat', at.space, 'desc', 50, undefined, end)).catch((e: Error) =>
      readError(d, e),
    );
    const oldest = Number(page.items.at(-1)?.create_time ?? 0);
    const items = page.items.filter((m) => Number(m.create_time) < before).reverse();
    // When a single second has more than a page, skips that second instead of looping forever.
    return { messages: await said(d, at, items), next: page.next ? Math.min(oldest, before - 1000) : undefined };
  }
  if (isPlain(at.thread)) return { messages: [], next: undefined };
  const thread = at.thread;
  const fetch = async () => {
    let token = cursor;
    for (let i = 0; i < THREAD_SCAN_LIMIT; i++) {
      const page = await d.api.messages('thread', thread, 'desc', 50, token);
      const items = page.items.filter((m) => Number(m.create_time) < before);
      if (items.length || !page.next) {
        const oldest = Number(items.at(-1)?.create_time ?? 0);
        return {
          items: items.reverse(),
          next: page.next ? Math.min(oldest, before - 1000) : undefined,
          cursor: page.next,
        };
      }
      token = page.next;
    }
    return { items: [] as ApiMessage[], next: undefined, cursor: undefined };
  };
  const got = await inTime(fetch()).catch((e: Error) => readError(d, e));
  return {
    messages: await said(d, at, got.items),
    next: got.next,
    ...(got.cursor ? { cursor: got.cursor } : {}),
  };
}

/**
 * Looks up one message by id and verifies it belongs to at (INV-06). Returns undefined if not found, deleted, or
 * outside at.
 */
export async function feishuMessage(d: HistoryDeps, at: ThreadRef, id: string): Promise<HistoryMessage | undefined> {
  if (isPlain(at.thread)) return undefined;
  let items: ApiMessage[];
  try {
    items = await inTime(d.api.message(id));
  } catch (e) {
    // Message not found / invalid id returns undefined; permission or transient failures throw.
    if (e instanceof FeishuApiError && (e.code === 230011 || e.code === 230001)) return undefined;
    throw readError(d, e as Error);
  }
  const first = items.find((m) => m.message_id === id) ?? items[0];
  if (!first || first.deleted || first.chat_id !== at.space) return undefined;
  const samePlace = at.thread ? first.thread_id === at.thread : !first.root_id;
  if (!samePlace) return undefined;
  return (await said(d, at, [first]))[0];
}

/** The quoted message. Even if its content cannot be read, says which one was quoted: it may be a task card. */
export async function quotedMessage(d: HistoryDeps, chatId: string, id: string): Promise<HistoryMessage> {
  const unknown = { id, sender: { name: '' }, text: '', fromBrain: false };
  const get = async () => (await readable(d, chatId, (await d.api.message(id)).slice(0, 1)))[0];
  const timeout = delay(QUOTE_WAIT_MS, undefined, { ref: false });
  const got = await Promise.race([get(), timeout]).catch((e: Error) =>
    d.warn(tr`Cannot read the quoted message: ${e.message}`),
  );
  return got ?? { ...unknown, mentionsBrain: false };
}

export async function feishuHistory(d: HistoryDeps, at: ThreadRef, cursor: string | undefined): Promise<HistoryPage> {
  if (isPlain(at.thread)) return { messages: [], cursor, omitted: 0 };
  let got: Awaited<ReturnType<typeof newerThan>>;
  try {
    got = await inTime(fetchNew(d.api, at, cursor));
  } catch (e) {
    // Most often the permission to read all messages in a group is missing: uses only the message that mentioned the
    // bot instead of failing the turn.
    const code = e instanceof FeishuApiError ? tr` (error code ${e.code})` : '';
    d.warn(
      tr`Cannot read the chat history${code}; using only the message that mentions the bot this time: ${(e as Error).message}`,
    );
    return { messages: [], cursor, omitted: 0 };
  }
  return { messages: await said(d, at, got.items), cursor: got.newest ?? cursor, omitted: got.truncated ? 1 : 0 };
}
