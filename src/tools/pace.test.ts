import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { guideText, helpText, listText } from './catalog.ts';
import { parseTool } from './manifest.ts';
import { Pace, type Visit } from './pace.ts';
import { ToolStore } from './store.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-26T00:00:00Z');

/** A fake clock: sleeping moves it forward by that much. Every run is recorded as in reality. */
function setup() {
  const db = new DatabaseSync(':memory:');
  const store = new ToolStore(db);
  let now = START;
  const make = () =>
    new Pace(
      store,
      () => now,
      async (ms) => {
        now += ms;
      },
    );
  let pace = make();
  const starts: number[] = [];
  const record = (v: Visit, ok: boolean) => {
    const base = {
      sessionKey: 's',
      turnId: 1,
      commander: 'c',
      tool: 'opencli',
      params: {},
      reason: '',
      ms: 0,
      bytes: 0,
    };
    const resource = `tools/opencli/${v.site}`;
    const outcome = ok ? ('ok' as const) : ('failed' as const);
    store.record({ ...base, action: v.name, resource, access: v.access, outcome, keys: '', grantedBy: '', ticket: '' });
    db.prepare('UPDATE tool_calls SET at = ? WHERE id = (SELECT max(id) FROM tool_calls)').run(
      new Date(now).toISOString(),
    );
  };
  const visit = (command: string, access: 'read' | 'write' = 'read', site = 'xiaohongshu'): Visit => ({
    ...{ site, label: '小红书', access },
    name: `${site} ${command}`,
  });
  /** The agent runs once; returns the reason if refused. */
  const go = async (v: Visit, { ok = true, blocked = false } = {}) => {
    const why = pace.refuse(v);
    if (why) return why;
    const r = await pace.run(v, async () => {
      starts.push(now);
      now += 1000;
      return { blocked };
    });
    if (r) record(v, ok);
    return r ? '执行了' : '没执行';
  };
  return {
    ...{ store, starts, go, visit },
    pass: (ms: number) => {
      now += ms;
    },
    restart: () => {
      pace = make();
    },
  };
}
const gaps = (starts: number[]) => starts.slice(1).map((s, i) => s - 1000 - (starts[i] as number));

it('one at a time per website, 10 to 25 seconds apart; a restart keeps counting; other websites do not wait', async () => {
  const s = setup();
  const all = await Promise.all([1, 2, 3].map(() => s.go(s.visit('search'))));
  assert.deepEqual(all, Array(3).fill('执行了'));
  s.restart();
  await s.go(s.visit('search'));
  const seen = gaps(s.starts);
  assert.ok(seen.every((g) => g >= 10_000 && g <= 25_000) && new Set(seen).size > 1, String(seen));
  const at = s.starts.at(-1) as number;
  await s.go(s.visit('search', 'read', 'zhihu'));
  assert.equal(s.starts.at(-1), at + 1000);
});

it('a queue that is too long, more than 60 in an hour or 200 in a day asks to come back later, and frees up when the time comes', async () => {
  const s = setup();
  const six = await Promise.all(Array.from({ length: 6 }, () => s.go(s.visit('search'))));
  assert.deepEqual(
    six.map((x) => x === '执行了'),
    [true, true, true, false, false, false],
  );
  assert.match(six[3] as string, /还有 3 个操作在排队/);
  for (let i = 3; i < 200; i++) {
    if (i % 60 === 0) {
      assert.match(await s.go(s.visit('note')), /1 小时内已使用 60 次，请在 .* 之后/, String(i));
      s.pass(HOUR);
    }
    assert.equal(await s.go(s.visit('note')), '执行了', String(i));
  }
  assert.match(await s.go(s.visit('note')), /已使用 200 次，请在 .* 之后再执行。不要循环重试/);
  s.pass(24 * HOUR);
  assert.equal(await s.go(s.visit('note')), '执行了');
});

it('writes are 3 to 5 minutes apart, 10 a day; posts are 3 hours apart, 3 a day, and failed ones do not count; queries are unaffected', async () => {
  const s = setup();
  const [like, post] = [s.visit('comment', 'write'), s.visit('publish', 'write')];
  assert.equal(await s.go(like), '执行了');
  s.pass(2 * MINUTE);
  assert.match(await s.go(like), /间隔几分钟/);
  assert.equal(await s.go(s.visit('search')), '执行了');
  s.pass(4 * MINUTE);
  assert.equal(await s.go(post, { ok: false }), '执行了');
  s.pass(6 * MINUTE);
  assert.equal(await s.go(post), '执行了');
  s.pass(6 * MINUTE);
  assert.match(await s.go(post), /间隔 3 小时/);
  assert.equal(await s.go(like), '执行了');
  for (let i = 0; i < 2; i++) {
    s.pass(3 * HOUR);
    assert.equal(await s.go(post), '执行了');
  }
  s.pass(3 * HOUR);
  assert.match(await s.go(post), /已发布 3 次/);
  for (let i = 0; i < 4; i++) {
    s.pass(6 * MINUTE);
    assert.equal(await s.go(like), '执行了');
  }
  s.pass(6 * MINUTE);
  assert.match(await s.go(like), /已写入 10 次/);
});

it('when the website asks for verification, queued calls do not run and later ones are refused until an admin deals with it; a restart remembers it', async () => {
  const s = setup();
  const [first, second] = await Promise.all([s.go(s.visit('search'), { blocked: true }), s.go(s.visit('note'))]);
  assert.deepEqual([first, second, s.starts.length], ['执行了', '没执行', 1]);
  s.restart();
  s.pass(48 * HOUR);
  assert.match(await s.go(s.visit('search')), /已暂停.*不要重试，也不要换其他方式/);
  s.store.resume('xiaohongshu');
  assert.equal(await s.go(s.visit('search')), '执行了');
});

it('while another action runs, a write does not start, so no approval is wasted', async () => {
  const s = setup();
  const read = s.go(s.visit('search'));
  assert.match(await s.go(s.visit('comment', 'write')), /之前的批准仍然有效/);
  await read;
});

it('the agent sees the limits: the catalog says to read the usage first, and the usage states them; nothing is mentioned when these websites are not open', () => {
  const tool = (resources: string[]) =>
    parseTool('opencli', [
      { path: 'tool.json', content: JSON.stringify({ description: 'x', use: 'opencli', resources }) },
    ]);
  const own = tool(['36kr', 'xiaohongshu']);
  for (const text of [guideText([own], false), listText([own])])
    assert.match(text, /小红书 uses a real account shared by the team.*Run th help opencli/);
  assert.doesNotMatch(guideText([own], true), /th help/, 'the front desk cannot run commands');
  assert.match(
    helpText(own),
    /before using 小红书[\s\S]*stop using that website at once[\s\S]*Do not post, comment, like or follow in bulk/,
  );
  for (const text of [guideText([tool(['36kr'])], false), helpText(tool(['36kr']))])
    assert.doesNotMatch(text, /real account/);
});
