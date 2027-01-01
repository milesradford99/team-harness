// How the recent chat is cut (D-111): if a gap is not stated, the agent does not know to look further and works from an
// incomplete record.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { HistoryMessage, Identity } from '../contracts/index.ts';
import { stamp } from './context.ts';
import { messagePrompt, withBrief } from './front-prompt.ts';
import { recentChat, shortBrief } from './recent-chat.ts';

const msg = (n: number, text: string, fromBrain = false): HistoryMessage => ({
  ...{ id: `m${n}`, sender: { name: fromBrain ? '机器人' : 'qa-amy' }, text, fromBrain, mentionsBrain: false },
  at: n * 1000,
});
const sizes = (chat: HistoryMessage[]) => recentChat(chat).chat.map((m) => m.text.length);

it("people's messages stay as they are; the bot's latest answer is kept in full, and earlier ones keep only the beginning with a note on how to read the rest (with 200-char tolerance)", () => {
  const chat = [
    msg(1, '旧'.repeat(501), true),
    msg(2, '问'.repeat(500)),
    msg(3, '新'.repeat(3000), true),
    msg(4, '好'),
  ];
  const got = recentChat(chat);
  assert.equal(got.dropped, 0);
  assert.equal(
    got.chat[0]?.text,
    `${'旧'.repeat(300)}… (201 more characters, call read_chat with message="m1" and from=300 to see them)`,
  );
  assert.deepEqual(
    got.chat.slice(1).map((m) => m.text),
    chat.slice(1).map((m) => m.text),
  );
  // Within 200-char tolerance of 300, kept in full without cutting.
  assert.deepEqual(sizes([msg(1, '旧'.repeat(500), true), msg(2, '新', true)]), [500, 1]);
});

it('at most 6,000 characters in all, dropping the earliest first; a latest answer that does not fit is cut to the space left, not dropped', () => {
  const long = Array.from({ length: 5 }, (_, i) => msg(i, '长'.repeat(1900)));
  assert.deepEqual(sizes(long), [1900, 1900, 1900]);
  assert.equal(recentChat(long).dropped, 2);
  const answer = msg(1, '答'.repeat(5900), true);
  const after = recentChat([msg(0, '早'.repeat(200)), answer, msg(2, '说'.repeat(1000))]);
  assert.match(
    after.chat[0]?.text ?? '',
    /^答{5000}… \(900 more characters, call read_chat with message="m1" and from=5000 to see them\)$/,
  );
  assert.equal(after.dropped, 1);
  // Later messages already fill the space, yet its beginning stays.
  const full = [answer, ...Array.from({ length: 3 }, (_, i) => msg(i + 2, '说'.repeat(2000)))];
  assert.match(recentChat(full).chat[0]?.text ?? '', /^答{300}…/);
  assert.deepEqual(recentChat([]), { chat: [], dropped: 0 });
});

const from: Identity = { channel: 't', id: 'bob', name: 'pm-bob' };
const front = (chat: HistoryMessage[], o: { fresh?: boolean }) =>
  messagePrompt({ chat, omitted: 0, files: new Map(), tasks: [], older: 2, ...o }, { id: 'x', from, text: '看看' });

it('front desk: cut in a new session with the time to page back from; in a continuing session everything stays as is', () => {
  const chat = [msg(1, '旧'.repeat(600), true), ...Array.from({ length: 5 }, (_, i) => msg(i + 2, '长'.repeat(1900)))];
  const short = front(chat, { fresh: true });
  assert.ok(
    short.includes(
      `(Earlier messages are not listed; if you need them, use read_chat with before set to ${stamp(4000)})`,
    ),
    short,
  );
  assert.equal(short.match(/\[qa-amy\]/g)?.length, 3);
  assert.match(short, /use find_tasks/);
  const all = front(chat, {});
  assert.match(all, /旧{600}/);
  assert.equal(all.match(/\[qa-amy\]/g)?.length, 5);
  assert.doesNotMatch(all, /messages are not listed|use read_chat/);
});

it('task: limits the chat brought along and notes the time to start from', () => {
  const chat = Array.from({ length: 5 }, (_, i) => msg(i + 1, '长'.repeat(1900)));
  const short = shortBrief({ chat, earlier: 1000, note: '补充' });
  assert.deepEqual([short.chat?.length, short.earlier, short.note], [3, 3000, '补充']);
  assert.equal(shortBrief({ chat: chat.slice(3), earlier: 4000 }).earlier, 4000);
  assert.ok(!('earlier' in shortBrief({ chat: chat.slice(3) })));
  // When the channel gives no time, it still says that earlier messages were left out.
  const untimed = shortBrief({ chat: chat.map(({ at: _, ...m }) => m) });
  assert.match(withBrief(untimed, new Map(), '做'), /\(Earlier messages are not listed\)\n\[qa-amy\] 长/);
  assert.doesNotMatch(withBrief({ chat }, new Map(), '做'), /not listed/);
});
