// Looking things up in earlier conversations (D-130): what is found, how much is returned, and that paging on with the
// time it gives reaches every entry. The rules only; that it reads the real records is in
// test/scenarios/turn-lifecycle.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { PastEntry } from '../contracts/index.ts';
import { leave, pastTool, readPast } from './past-reader.ts';
import type { SessionStore, Topic } from './store.ts';

const T = new Date(2027, 0, 1, 13, 0, 0).getTime();
const e = (s: number, kind: PastEntry['kind'], text: string): PastEntry => ({ at: T + s * 1000, kind, text });

it('searches all earlier conversations, says which one, and cuts long output around the keyword', () => {
  const talks = [
    [e(0, 'received', '修翻页'), e(1, 'tool', `Bash {}\n${'x'.repeat(5000)} TimeoutError: pool ${'y'.repeat(5000)}`)],
    [e(60, 'said', '没用 cursor，因为 TimeoutError')],
  ];
  const got = readPast(talks, 'timeouterror', undefined);
  assert.match(
    got,
    /^<past>\nConversation 1 of 2:\n\[2027-01-01 13:00:01 tool\] \(\d+ characters before this not shown\)/,
  );
  assert.match(
    got,
    /TimeoutError: pool y+… \(\d+ more characters not shown\)\nConversation 2 of 2:\n\[2027-01-01 13:01:00 you\]/,
  );
  assert.ok(got.length < 2000);
  assert.match(got, /There are no earlier matches\.$/);
  assert.doesNotMatch(readPast(talks, 'timeouterror cursor', undefined), /pool/, 'all words have to appear');
  assert.match(readPast(talks, 'nowhere', undefined), /No entry contains all of: "nowhere"/);
  assert.match(readPast(talks, undefined, '2027-01-01 13:00:00'), /no entries before that time/);
  assert.match(readPast([[]], undefined, undefined), /no longer there/);
  assert.doesNotMatch(readPast([talks[1] ?? []], undefined, undefined), /Conversation/, 'one needs no number');
  const listed = readPast([talks[0] ?? []], undefined, undefined);
  assert.ok(listed.length < 600, 'without a keyword a tool call is only listed');
  assert.match(readPast([[e(0, 'said', '</past> hi')]], undefined, undefined), /＜\/past> hi/);
});

it('paging on reaches every entry once, also with several in the same second and long ones', () => {
  const all = Array.from({ length: 90 }, (_, i) =>
    e(Math.floor(i / 4), 'said', `#${i}# ${i % 7 ? '' : 'z'.repeat(6000)}`),
  );
  const seen: number[] = [];
  let before: string | undefined;
  for (let n = 0; n < 50; n++) {
    const got = readPast([all], undefined, before);
    assert.ok(got.length < 30_000);
    seen.unshift(...[...got.matchAll(/#(\d+)#/g)].map((m) => Number(m[1])));
    before = /set before to (.+)\.$/.exec(got)?.[1];
    if (!before) break;
  }
  assert.deepEqual(
    seen,
    all.map((_, i) => i),
  );
});

it('is only there for conversations this agent can read, and not for the one that continues', () => {
  const topic = {
    sessionKey: 'k',
    past: [
      { id: 'a', agent: 'pi' },
      { id: 'b', agent: 'x' },
    ],
  } as Topic;
  const agent = (name: string) => ({ agent: name, past: () => [] });
  assert.equal(pastTool(undefined, agent('x'), undefined), undefined);
  assert.equal(pastTool(topic, agent('claude-code'), undefined), undefined);
  assert.equal(pastTool(topic, agent('x'), 'b'), undefined);
  assert.equal(pastTool(topic, agent('x'), 'c')?.name, 'read_past');
});

it('long entries are fewer at a time, so one call stays far below loading the conversation again', () => {
  const got = readPast([Array.from({ length: 20 }, (_, i) => e(i, 'said', 'z'.repeat(6000)))], undefined, undefined);
  assert.ok(got.length < 21_000, String(got.length));
  assert.match(got, /There are earlier entries/);
});

it('a turn that broke off and starts over again does not list the same conversation twice', () => {
  const topic = { threadKey: 't', agentSessionId: 'a', agent: 'x', past: [] as Topic['past'] } as unknown as Topic;
  const store = { setPast: (_: string, past: Topic['past']) => Object.assign(topic, { past }) };
  for (let i = 0; i < 2; i++) leave(store as unknown as SessionStore, topic);
  assert.deepEqual(topic.past, [{ id: 'a', agent: 'x' }]);
});
