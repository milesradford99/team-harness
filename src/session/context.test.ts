// How the context is put together: what stays, where a gap is marked, where later messages go. If it is wrong, the
// agent takes discussion for a command or loses the question that opened the thread.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HistoryMessage, Identity } from '../contracts/index.ts';
import { MAX_BOT_CHARS, MAX_CHARS, MAX_CONTEXT, promptWithContext, stamp, TOLERANCE } from './context.ts';

const bob: Identity = { channel: 't', id: 'bob', name: 'pm-bob' };
const msg = (id: string, text: string, o: Partial<HistoryMessage> = {}): HistoryMessage => ({
  id,
  sender: { name: 'qa-amy' },
  text,
  fromBrain: false,
  mentionsBrain: false,
  ...o,
});

describe('the context added to a command on @', () => {
  it('with no other messages, it is the command itself', () => {
    const page = { messages: [msg('c', '查一下', { mentionsBrain: true })], cursor: '1', omitted: 0 };
    assert.equal(promptWithContext(page, 'c', bob, '查一下'), '查一下');
  });

  it("with too many messages in a thread's first turn, the first one stays and the gap is marked after it with read_chat hint; each is cut beyond limit + tolerance", () => {
    const t0 = new Date(2027, 0, 1, 12, 0, 0).getTime();
    const many = Array.from({ length: MAX_CONTEXT + 10 }, (_, i) => msg(`m${i}`, `第 ${i} 条`, { at: t0 + i * 1000 }));
    many[1] = msg('m1', 'x'.repeat(MAX_CHARS + TOLERANCE + 5));
    const page = { messages: [...many, msg('c', '为什么', { mentionsBrain: true })], cursor: '9', omitted: 0 };
    const lines = promptWithContext(page, 'c', bob, '为什么', true).split('\n');
    assert.equal(lines[1], '[qa-amy] 第 0 条');
    assert.equal(
      lines[2],
      `(10 messages omitted here; to read them, call read_chat with before="${stamp(t0 + 11_000)}")`,
    );
    assert.equal(lines.at(-1), "pm-bob's command: 为什么");
    // In a task started from the main chat, hints include where="thread".
    const inTask = promptWithContext(page, 'c', bob, '为什么', false, false, new Map(), true).split('\n');
    assert.equal(
      inTask[1],
      `(10 messages omitted here; to read them, call read_chat with where="thread" and before="${stamp(t0 + 10_000)}")`,
    );
    assert.doesNotMatch(inTask.join('\n'), /第 0 条/);
    const clipped = promptWithContext(
      { ...page, messages: [many[1] as HistoryMessage, page.messages.at(-1) as HistoryMessage] },
      'c',
      bob,
      '为什么',
    );
    assert.match(
      clipped,
      /x… \(205 more characters not shown; to read the rest, call read_chat with message="m1" and from=2000\)/,
    );
    // Within tolerance (<= MAX_CHARS + TOLERANCE), kept in full without truncating.
    const almost = msg('m2', 'y'.repeat(MAX_CHARS + TOLERANCE));
    const kept = promptWithContext(
      { ...page, messages: [almost, page.messages.at(-1) as HistoryMessage] },
      'c',
      bob,
      '为什么',
    );
    assert.ok(kept.includes('y'.repeat(MAX_CHARS + TOLERANCE)));
    assert.doesNotMatch(kept, /more characters not shown/);
  });

  it('the latest reply from another bot gets up to MAX_BOT_CHARS + TOLERANCE in full, while older bot replies stay at MAX_CHARS', () => {
    const oldBot = msg('b1', 'a'.repeat(MAX_CHARS + TOLERANCE + 10), { fromBot: true, sender: { name: 'bot "a"' } });
    const newBot = msg('b2', 'b'.repeat(MAX_BOT_CHARS + TOLERANCE), { fromBot: true, sender: { name: 'bot "a"' } });
    const page = { messages: [oldBot, newBot, msg('c', '改一下', { mentionsBrain: true })], cursor: '3', omitted: 0 };
    const p = promptWithContext(page, 'c', bob, '改一下', false, false, new Map(), true);
    assert.match(
      p,
      /a… \(210 more characters not shown; to read the rest, call read_chat with where="thread", message="b1" and from=2000\)/,
    );
    assert.ok(p.includes('b'.repeat(MAX_BOT_CHARS + TOLERANCE)));
    // Beyond MAX_BOT_CHARS + TOLERANCE, even the latest bot reply is cut with a continuation hint.
    const hugeBot = msg('b3', 'c'.repeat(MAX_BOT_CHARS + TOLERANCE + 50), {
      fromBot: true,
      sender: { name: 'bot "a"' },
    });
    const p2 = promptWithContext(
      { messages: [hugeBot, msg('c', '改一下', { mentionsBrain: true })], cursor: '4', omitted: 0 },
      'c',
      bob,
      '改一下',
      false,
      false,
      new Map(),
      true,
    );
    assert.match(
      p2,
      /c… \(250 more characters not shown; to read the rest, call read_chat with where="thread", message="b3" and from=6000\)/,
    );
  });

  it("messages sent while the command was queued come after it; the bot's own messages and other @ commands are not context", () => {
    const page = {
      messages: [
        msg('a', '第二页少一条'),
        msg('b', '收到', { fromBrain: true }),
        msg('c', '为什么', { mentionsBrain: true }),
        msg('d', '补充：只在生产环境'),
        msg('e', '另一个问题', { mentionsBrain: true }),
      ],
      cursor: '5',
      omitted: 0,
    };
    const p = promptWithContext(page, 'c', bob, '为什么');
    assert.match(
      p,
      /第二页少一条\n\npm-bob's command: 为什么\n\n\(Team Harness\) New messages in the thread after the command[^\n]*\n\[qa-amy\] 补充：只在生产环境$/,
    );
    assert.doesNotMatch(p, /收到|另一个问题/);
  });
});
