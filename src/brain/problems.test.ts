// D-136: problems of the service are put together from everywhere, and what leaves for an agent or a bug report does
// not say whose they are.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { LogLine } from '../config/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { SessionStore, ToolErrors } from '../session/index.ts';
import { ToolStore } from '../tools/index.ts';
import { digest, handedNow, unhandled } from './problem-digest.ts';
import { issueLink, ProblemReports } from './problem-reports.ts';
import { ProblemWatch, WatchedProblems } from './problem-watch.ts';
import { type Problem, problemsSince } from './problems.ts';
import { redactor } from './redact.ts';
import type { State } from './state.ts';

const KEY = 'k3y-of-the-model';
const secrets = {
  list: () => [{ name: 'model' }],
  get: () => KEY,
} as unknown as State['secrets'];

function open() {
  const db = new DatabaseSync(':memory:');
  const store = new SessionStore(db);
  const names = new AccessHistory(db);
  names.remember('feishu:on_1', 'pm-bob');
  names.remember('feishu:oc_secret', '并购小组');
  names.remember('bot:cli_2', '助手');
  const grants = new Grants(db, 'cli:t');
  grants.register('github', ['acme/order-service'], ['acme/merger']);
  grants.grant('feishu:oc_secret', 'read', 'github/acme/merger');
  /** A turn of pm-bob in a group. */
  const turn = (space: string, error?: string) => {
    const thread = { space, thread: `t${Math.random()}` };
    const who = { channel: 'feishu', id: 'on_1', name: 'pm-bob' };
    const id = store.enqueue(`k${Math.random()}`, `m${Math.random()}`, thread, who, '做') as number;
    db.prepare('UPDATE turns SET status = ?, error = ? WHERE id = ?').run(error ? 'failed' : 'done', error ?? null, id);
    return id;
  };
  const collect = (log: LogLine[] = []) => problemsSince({ db, secrets, dataDir: '/x' }, Date.now() - 1000_000, log);
  return { db, grants, turn, collect };
}

describe('putting problems together', () => {
  it('the same problem with other numbers is one entry; a failed task is not counted again from the log', () => {
    const t = open();
    const [a, b] = [t.turn('oc_1', 'the disk is full (12 MB left)'), t.turn('oc_1', 'the disk is full (9 MB left)')];
    const line = (text: string, level: LogLine['level'] = 'error') => ({ at: Date.now(), level, text });
    const all = t.collect([
      line(`Turn ${a} failed: the disk is full (12 MB left)`),
      line('Cannot update card 71'),
      line('Cannot update card 72'),
      line('started', 'info'),
    ]);
    assert.deepEqual(all.map((p) => [p.source, p.times, p.turns]).sort(), [
      ['log', 2, []],
      ['task', 2, [b, a]],
    ]);
  });

  it('a used-up quota, a request that worked in a later round and commands that fail are counted as minor', () => {
    const t = open();
    t.turn('oc_1', "You've hit your 5-hour limit · resets 3pm (Asia/Shanghai)");
    t.turn('oc_1', 'Claude 账号的每周额度已用完');
    t.turn('oc_1', '模型服务的额度已用完，或请求过于频繁');
    const first = t.turn('oc_1', 'API Error: 502');
    const again = t.turn('oc_1');
    t.db.prepare('UPDATE turns SET reply_id = ? WHERE id = ?').run(first, again);
    const errors = new ToolErrors(t.db);
    errors.add(first, 'Bash', '');
    errors.add(first, 'mcp__team__wait', 'Failed: no such PR');
    const all = t.collect();
    assert.deepEqual(
      all.filter((p) => !p.minor).map((p) => p.text),
      ['任务执行失败: 模型服务的额度已用完，或请求过于频繁', '任务中调用 wait 失败: Failed: no such PR'],
    );
    assert.equal(all.length, 6);
  });

  it('INV-06: from a group that can read sensitive repositories only the kind of problem is handed on', () => {
    const t = open();
    assert.ok(t.grants.exclusive('feishu:oc_secret'));
    const call = (turnId: number) =>
      new ToolStore(t.db).record({
        ...{
          sessionKey: 's',
          turnId,
          commander: 'feishu:on_1',
          tool: 'crm',
          action: 'search 收购价',
          resource: 'tools/crm',
        },
        ...{ access: 'read', params: {}, outcome: 'failed', reason: '没有找到“收购价”', ms: 1, bytes: 0, keys: '' },
        ...{ grantedBy: '', ticket: '' },
      });
    const [hidden, open_] = [t.turn('oc_secret', '收购价 500 万写不进去'), t.turn('oc_1', '普通群的原因')];
    call(hidden);
    new ToolErrors(t.db).add(hidden, 'mcp__team__wait', '收购价');
    const safe = t.collect().map((p) => p.safe);
    assert.ok(!safe.some((s) => s.includes('收购')), safe.join('\n'));
    assert.equal(safe.length, 4);
    assert.ok(safe.some((s) => s.includes('普通群的原因')));
    call(open_);
    assert.ok(t.collect().some((p) => p.safe.includes('没有找到')));
  });
});

it('names, repositories, addresses and credentials are taken out; what says where it broke stays', () => {
  const { db } = open();
  const redact = redactor(secrets, new AccessHistory(db));
  const cases: [string, string][] = [
    [`pm-bob in 并购小组 asked 助手`, '[person] in [group] asked [bot]'],
    ['cannot read acme/order-service, order-service is gone', 'cannot read [repository], [repository] is gone'],
    [`key ${KEY} and sk-ant-abcdef123456`, 'key [credential] and [credential]'],
    ['Authorization: Bearer abcdefgh12345', 'Authorization: Bearer [credential]'],
    ['password=hunter2&x', 'password=[credential]'],
    ['https://git.acme.internal/a/b?token=1 and 10.1.2.3:8080', '[address] and [address]'],
    ['https://github.com/acme/x/pull/3', 'https://github.com/[path]'],
    ['mail bob@acme.com, chat oc_a1b2c3d4e5f6', 'mail [email], chat [id]'],
    ['at /home/dev/work/plan.md', 'at [path]'],
    [
      'at /home/dev/.local/lib/team-harness/versions/1a2b/dist/session/store.js:12',
      'at [path]/team-harness/versions/1a2b/dist/session/store.js:12',
    ],
    ['connect ECONNREFUSED 127.0.0.1:80 in turn-runner.ts', 'connect ECONNREFUSED 127.0.0.1:80 in turn-runner.ts'],
    ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'],
  ];
  for (const [text, want] of cases) assert.equal(redact(text), want);
});

it('only new problems and those that became much more frequent are handed over; one that was gone counts as new', () => {
  const p = (id: string, times: number, minor = false) => ({ id, times, minor }) as Problem;
  const handed = { a: 4, b: 4, c: 1, gone: 2 };
  const all = [p('a', 12), p('b', 11), p('c', 9), p('new', 1), p('small', 50, true)];
  const given = unhandled(all, handed);
  assert.deepEqual(
    given.map((x) => x.id),
    ['a', 'new'],
  );
  assert.deepEqual(handedNow(all, handed, given), { a: 12, b: 4, c: 1, new: 1 });
  const [bad, warn] = [
    { ...p('x', 1), source: 'log', level: 'bad' } as const,
    { ...p('y', 1), source: 'log', level: 'warn' } as const,
  ];
  assert.match(digest([bad, warn], [bad, warn]), /1\. \[service log, error\].*\n.*\n2\. \[service log, warning\]/);
});

it('the link for a new issue stays below the length GitHub accepts, and says that the text was cut', () => {
  const short = issueLink({ title: '标题', body: '正文' });
  assert.equal(new URL(short).searchParams.get('body'), '正文');
  const long = issueLink({ title: '标题', body: '很长'.repeat(2500) });
  assert.ok(long.length <= 6000 && long.length > 5900, String(long.length));
  assert.match(new URL(long).searchParams.get('body') ?? '', /很长\n\n\(Shortened/);
});

it('a bug report is redacted and only kept; the agent gets the link that a person submits', () => {
  const { db } = open();
  const reports = new ProblemReports({ db, secrets, dataDir: '/x' });
  assert.match(reports.keep('Cards stop updating', 'Seen by pm-bob at 10.2.3.4'), /issues\/new\?title=Cards/);
  assert.match(reports.list()[0]?.body ?? '', /^Seen by \[person\] at \[address\]\n\n---\nTeam Harness/);
  assert.throws(() => reports.keep('', 'x'), /title/);
});

it('without a private chat with the bot no task starts, and the console says what is missing; turning it off replaces the card', async () => {
  const { db, grants } = open();
  grants.setAdmin('feishu:on_1', true);
  const state = { db, secrets, dataDir: '/x' };
  const [p] = [{ id: 'a', source: 'log', level: 'bad', text: 'a', safe: 'a', times: 1, first: 1, last: 1 } as const];
  const row = new WatchedProblems(db);
  const settled: string[] = [];
  const watch = new ProblemWatch({
    ...{ state, channel: 'feishu', problems: () => [{ ...p, turns: [], minor: false }] },
    ...{ tell: async () => true, settle: async (c) => void settled.push(c.title) },
    assign: async () => assert.fail('started'),
  });
  row.ask({ who: 'feishu:on_1' });
  row.set({ state: 'on', run: true });
  await watch.tend();
  assert.match(row.get()?.trouble ?? '', /需要先给该机器人发一条私聊消息/);
  row.set({ state: 'off' });
  await watch.tend();
  await watch.tend();
  assert.deepEqual(settled, ['已关闭运行问题分析'], 'once');
});
