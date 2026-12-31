// The title after finishing comes from the first line of the answer (D-61). Models write that line in different ways;
// these came from real models (docs/evidence.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newView, type ReplyView, render } from './reply-view.ts';
import { stampSteps, stepLine } from './step-view.ts';

const shown = (answer: string) => {
  const c = render(1, { ...newView(), phase: 'ended', ending: { how: 'ok' }, answer } as ReplyView);
  return [c.title, c.answer];
};

test('a conclusion on the first line becomes the title and is not repeated in the body', () => {
  assert.deepEqual(shown('修好了，PR 已经开好\n\n- 改了一处'), ['修好了，PR 已经开好', '- 改了一处']);
  assert.deepEqual(shown('**可以**。但要分页。\n细节'), ['可以。但要分页', '细节']);
});

test('a first line with a path or link, or one that is too long: short title, full body', () => {
  const cause = '原因是 `order-service/src/orders.ts:30-32` 的 `slice` 结束下标写错了。\n\n细节';
  assert.deepEqual(shown(cause), ['原因是 orders.ts:30-32 的 slice 结束下标写错了', cause]);
  const pr = '修好了，PR 已开：https://git.example.com/a/b/pull/1\n\n细节';
  assert.deepEqual(shown(pr), ['修好了，PR 已开', pr]);
  const failed = '没看成：抓取 `https://example.com/a` 时返回了 502。\n\n细节';
  assert.deepEqual(shown(failed), ['没看成：抓取 example.com 时返回了 502', failed]);
  const long = `每页少一条。${'原因说来话长'.repeat(12)}\n细节`;
  assert.deepEqual(shown(long), ['每页少一条', long]);
});

test('a first line that is not a conclusion: the title says done, and the body is complete', () => {
  for (const a of [
    '1. 第一条\n2. 第二条',
    '原因有两个：\n- 一',
    '```ts\nx\n```',
    'PR：https://a.b/c/pull/1\n已开',
    '只有一行',
  ])
    assert.deepEqual(shown(a), ['已完成', a]);
});

test('steps record when they first started: not before they start, and unchanged afterwards', () => {
  const t1 = new Date(2026, 0, 1, 14, 5).getTime();
  const t2 = new Date(2026, 0, 1, 14, 6).getTime();
  const first = stampSteps(
    [],
    [
      { text: '看代码', state: 'doing' },
      { text: '跑测试', state: 'todo' },
    ],
    t1,
  );
  assert.deepEqual(first, [
    { text: '看代码', state: 'doing', at: t1 },
    { text: '跑测试', state: 'todo' },
  ]);
  const second = stampSteps(
    first,
    [
      { text: '看代码', state: 'done' },
      { text: '跑测试', state: 'doing' },
    ],
    t2,
  );
  assert.deepEqual(second, [
    { text: '看代码', state: 'done', at: t1 },
    { text: '跑测试', state: 'doing', at: t2 },
  ]);
  const done = second[0];
  assert.ok(done);
  assert.equal(stepLine(done), '✓ 01-01 14:05 看代码');
});

test('a card shows at most 8 steps: the one in progress always stays, with the number left out before and after', () => {
  const at = new Date(2026, 0, 1, 14, 5).getTime();
  const steps = Array.from({ length: 12 }, (_, i) => ({
    text: `第 ${i + 1} 步`,
    state: i < 11 ? ('done' as const) : ('doing' as const),
    at,
  }));
  const card = render(1, { ...newView(), phase: 'working', steps } as ReplyView);
  const panel = card.panels.find((p) => p.title === '执行过程');
  assert.ok(panel);
  assert.equal(panel.lines.length, 9);
  assert.equal(panel.lines[0], '… 前面还有 4 步');
  assert.match(panel.lines[1] ?? '', /^✓ 01-01 14:05 第 5 步$/);
  assert.match(panel.lines.at(-1) ?? '', /^● 01-01 14:05 第 12 步$/);

  const todos = Array.from({ length: 12 }, (_, i) => ({
    text: `第 ${i + 1} 步`,
    state: i === 0 ? ('doing' as const) : ('todo' as const),
    at: i === 0 ? at : undefined,
  }));
  const card2 = render(1, { ...newView(), phase: 'working', steps: todos } as ReplyView);
  const panel2 = card2.panels.find((p) => p.title === '执行过程');
  assert.ok(panel2);
  assert.equal(panel2.lines[0], '● 01-01 14:05 第 1 步');
  assert.equal(panel2.lines.at(-1), '… 后面还有 4 步');
});

test('an old record without start times still shows its steps, just without times', () => {
  const old = [
    { text: '旧的一步', state: 'done' as const },
    { text: '旧的一步', state: 'done' as const },
  ];
  const card = render(1, { ...newView(), phase: 'ended', earlier: old } as ReplyView);
  const panel = card.panels.find((p) => p.title.startsWith('执行过程'));
  assert.ok(panel);
  assert.deepEqual(panel.lines, ['✓ 旧的一步', '✓ 旧的一步']);
  assert.equal(stepLine({ text: '没有时间', state: 'doing' }), '● 没有时间');
});
