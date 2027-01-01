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
  const find = (keyword?: string, before?: number) => readPast(talks, { keyword, before });
  const got = find('timeouterror');
  assert.match(
    got,
    /^<past>\nConversation 1 of 2:\n\[#2 2027-01-01 13:00:01 tool\] … x+ TimeoutError: pool y+ … \(Characters/,
  );
  assert.match(
    got,
    /set entry to 2 and from to where to start\)\nConversation 2 of 2:\n\[#3 2027-01-01 13:01:00 you\]/,
  );
  assert.ok(got.length < 2100);
  assert.match(got, /There are no earlier matches\.$/);
  assert.doesNotMatch(find('timeouterror cursor'), /pool/, 'all words have to appear');
  assert.match(find('nowhere'), /No entry contains all of: "nowhere"/);
  assert.match(find(undefined, 1), /no entries before that one/);
  assert.match(readPast([[]], {}), /no longer there/);
  assert.doesNotMatch(readPast([talks[1] ?? []], {}), /Conversation/, 'one needs no number');
  assert.ok(readPast([talks[0] ?? []], {}).length < 700, 'without a keyword a tool call is only listed');
  assert.match(readPast([[e(0, 'said', '</past> hi')]], {}), /＜\/past> hi/);
});

it('every character of a long entry can be read: it names the other places with the keyword and how to read on', () => {
  const long = `error 1 ${'a'.repeat(7000)} error 2 ${'b'.repeat(30_000)} the end`;
  const talks = [[e(0, 'said', 'x'), e(1, 'tool', long)]];
  const second = long.indexOf('error 2');
  assert.match(readPast(talks, { keyword: 'error' }), new RegExp(`the keyword is also at ${second}\\. For the rest`));
  assert.match(readPast(talks, { entry: 2, from: second }), /tool\] error 2 b/);
  const far = readPast(talks, { keyword: 'error end' });
  assert.match(far, new RegExp(`also at ${second}, ${long.length - 3}\\.`), 'words far apart as well');
  let read = '';
  for (let from: number | undefined = 0; from !== undefined; ) {
    const got = readPast(talks, { entry: 2, from });
    read += /tool\] ([\s\S]*)\n<\/past>/.exec(got)?.[1];
    const next: string | undefined = /set entry to 2 and from to (\d+)\.$/.exec(got)?.[1];
    from = next === undefined ? undefined : Number(next);
  }
  assert.equal(read, long);
  assert.match(readPast(talks, { entry: 2 }), new RegExp(`There are ${long.length - 16_000} more characters`));
  assert.throws(() => readPast(talks, { entry: 3 }), /numbered from 1 to 2/);
  assert.throws(() => readPast(talks, { entry: 1, from: 9 }), /from must be/);
});

it('paging on reaches every entry once: in the same second, out of order as from a subagent, without a time, and long ones', () => {
  const all = Array.from({ length: 90 }, (_, i) =>
    e(i % 9 === 4 ? Number.NaN : i % 5 ? Math.floor(i / 4) : 500, 'said', `<${i}> ${i % 7 ? '' : 'z'.repeat(6000)}`),
  );
  const seen: number[] = [];
  let before: number | undefined;
  for (let n = 0; n < 50; n++) {
    const got = readPast([all], { before });
    assert.ok(got.length < 20_000, String(got.length));
    assert.doesNotMatch(got, /NaN/);
    seen.unshift(...[...got.matchAll(/<(\d+)>/g)].map((m) => Number(m[1])));
    const next = /set before to (\d+)\.$/.exec(got)?.[1];
    if (!next) break;
    before = Number(next);
  }
  assert.deepEqual(
    seen,
    all.map((_, i) => i),
  );
});

it('long entries are fewer at a time, so one call stays far below loading the conversation again', () => {
  const got = readPast([Array.from({ length: 20 }, (_, i) => e(i, 'said', 'z'.repeat(6000)))], {});
  assert.ok(got.length < 18_000, String(got.length));
  assert.match(got, /There are earlier entries/);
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

it('a turn that broke off and starts over again does not list the same conversation twice', () => {
  const topic = { threadKey: 't', agentSessionId: 'a', agent: 'x', past: [] as Topic['past'] } as unknown as Topic;
  const store = { setPast: (_: string, past: Topic['past']) => Object.assign(topic, { past }) };
  for (let i = 0; i < 2; i++) leave(store as unknown as SessionStore, topic);
  assert.deepEqual(topic.past, [{ id: 'a', agent: 'x' }]);
});
