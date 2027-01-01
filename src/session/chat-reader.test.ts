// How read_chat pages, truncates with tolerance, and continues reading long single messages without dead ends.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChannelAdapter, EarlierPage, HistoryMessage, ThreadRef } from '../contracts/index.ts';
import { ChatReader, MAX_ALL, MAX_ONE } from './chat-reader.ts';
import { TOLERANCE } from './context.ts';
import type { Replies } from './replies.ts';

const thread: ThreadRef = { space: 'g1', thread: 't1' };
const msg = (id: string, text: string, at: number, sender = 'qa-amy'): HistoryMessage => ({
  id,
  sender: { name: sender },
  text,
  fromBrain: false,
  mentionsBrain: false,
  at,
});
const noFiles = async () => new Map<string, string[]>();

function reader(o: {
  earlier?: (target: ThreadRef, before: number, cursor?: string) => Promise<EarlierPage>;
  message?: (target: ThreadRef, id: string) => Promise<HistoryMessage | undefined>;
  recall?: (ms: HistoryMessage[]) => HistoryMessage[];
}) {
  const channel = {
    earlier: o.earlier ?? (async () => ({ messages: [], next: undefined })),
    message: o.message ?? (async () => undefined),
  } as unknown as ChannelAdapter;
  const replies = { recall: o.recall ?? ((ms: HistoryMessage[]) => ms) } as unknown as Replies;
  return new ChatReader({ channel, replies });
}

describe('ChatReader', () => {
  it('keeps messages within MAX_ONE + TOLERANCE in full, and gives exact continuation parameters when longer', async () => {
    const t0 = new Date(2027, 0, 1, 10, 0, 0).getTime();
    const fit = msg('m1', 'a'.repeat(MAX_ONE + TOLERANCE), t0);
    const over = msg('m2', 'b'.repeat(MAX_ONE + TOLERANCE + 10), t0 + 1000);
    const r = reader({ earlier: async () => ({ messages: [fit, over], next: undefined }) });

    const out = await r.read(thread, { where: 'thread' }, noFiles);
    assert.ok(out.includes('a'.repeat(MAX_ONE + TOLERANCE)));
    assert.match(
      out,
      /b… \(Characters 0 to 4000 of 4210\. To read the rest, call read_chat with where="thread", message="m2" and from=4000\)/,
    );
  });

  it('reads an arbitrarily long single message in chunks of MAX_ALL until the end, and recalls bot cards', async () => {
    const full = `${'A'.repeat(MAX_ALL)}${'B'.repeat(MAX_ALL)}END`;
    const stored = msg('m_long', '(card skeleton)', new Date(2027, 0, 1, 10, 0, 0).getTime(), 'bot "claude"');
    const r = reader({
      message: async (target, id) => (target === thread && id === 'm_long' ? stored : undefined),
      recall: (ms) => ms.map((m) => (m.id === 'm_long' ? { ...m, text: full } : m)),
    });

    const p1 = await r.read(thread, { message: 'm_long', from: 0, where: 'thread' }, noFiles);
    assert.ok(p1.includes('A'.repeat(MAX_ALL)));
    assert.match(
      p1,
      new RegExp(
        `There are ${MAX_ALL + 3} more characters\\. To continue, set where="thread", message to "m_long" and from to ${MAX_ALL}\\.`,
      ),
    );

    const p2 = await r.read(thread, { message: 'm_long', from: MAX_ALL, where: 'thread' }, noFiles);
    assert.ok(p2.includes('B'.repeat(MAX_ALL)));
    assert.match(
      p2,
      new RegExp(
        `There are 3 more characters\\. To continue, set where="thread", message to "m_long" and from to ${MAX_ALL * 2}\\.`,
      ),
    );

    const p3 = await r.read(thread, { message: 'm_long', from: MAX_ALL * 2, where: 'thread' }, noFiles);
    assert.ok(p3.includes('END'));
    assert.match(p3, /This is the end of the message\.$/);

    await assert.rejects(
      r.read(thread, { message: 'm_long', from: full.length }, noFiles),
      /from must be a whole number from 0 to/,
    );
    await assert.rejects(r.read(thread, { message: 'm_other', from: 0 }, noFiles), /not found in this thread/);
  });

  it('passes the opaque paging cursor across pages in a single lookup', async () => {
    const t0 = new Date(2027, 0, 1, 10, 0, 0).getTime();
    const seenCursors: (string | undefined)[] = [];
    const r = reader({
      earlier: async (_target, _before, cursor) => {
        seenCursors.push(cursor);
        if (!cursor) {
          return {
            messages: Array.from({ length: 10 }, (_, i) => msg(`b${i}`, `msg ${i + 10}`, t0 + (i + 10) * 1000)),
            next: t0 + 9000,
            cursor: 'tok_2',
          };
        }
        return {
          messages: Array.from({ length: 10 }, (_, i) => msg(`a${i}`, `msg ${i}`, t0 + i * 1000)),
          next: undefined,
        };
      },
    });
    const out = await r.read(thread, {}, noFiles);
    assert.deepEqual(seenCursors, [undefined, 'tok_2']);
    assert.ok(out.includes('msg 0') && out.includes('msg 19'));
    assert.match(out, /There are no earlier messages\.$/);
  });
});
