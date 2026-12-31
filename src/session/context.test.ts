// How the context is put together: what stays, where a gap is marked, where later messages go. If it is wrong, the
// agent takes discussion for a command or loses the question that opened the thread.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HistoryMessage, Identity } from '../contracts/index.ts';
import { MAX_CHARS, MAX_CONTEXT, promptWithContext } from './context.ts';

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

  it("with too many messages in a thread's first turn, the first one stays and the gap is marked after it; each is cut at the limit", () => {
    const many = Array.from({ length: MAX_CONTEXT + 10 }, (_, i) => msg(`m${i}`, `第 ${i} 条`));
    many[1] = msg('m1', 'x'.repeat(MAX_CHARS + 5));
    const page = { messages: [...many, msg('c', '为什么', { mentionsBrain: true })], cursor: '9', omitted: 0 };
    const lines = promptWithContext(page, 'c', bob, '为什么', true).split('\n');
    assert.equal(lines[1], '[qa-amy] 第 0 条');
    assert.equal(lines[2], '(10 messages omitted here)');
    assert.equal(lines.at(-1), "pm-bob's command: 为什么");
    // After the first turn only the latest stay, with the gap at the top.
    const later = promptWithContext(page, 'c', bob, '为什么', false).split('\n');
    assert.equal(later[1], '(10 messages omitted here)');
    assert.doesNotMatch(later.join('\n'), /第 0 条/);
    const clipped = promptWithContext(
      { ...page, messages: [many[1] as HistoryMessage, page.messages.at(-1) as HistoryMessage] },
      'c',
      bob,
      '为什么',
    );
    assert.match(clipped, /x… \(5 more characters not shown\)/);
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
