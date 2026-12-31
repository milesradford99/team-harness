// Contract: when the tool catalog does not fit in the system prompt, entries are shortened one by one; one more tool
// must not reduce all of them to names (D-79).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { guideText, listText } from './catalog.ts';
import type { Tool } from './manifest.ts';

const tools = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const actions = { query: { access: 'read' } };
    return { name: `tool-${i + 1}`, description: `查询第 ${i + 1} 个系统的运行日志`, actions } as unknown as Tool;
  });

it('entries that fit keep their description and the rest show only names, within a length limit', () => {
  const few = guideText(tools(20), false);
  assert.equal(few.match(/运行日志/g)?.length, 20);
  assert.doesNotMatch(few, /only the names/);
  const many = guideText(tools(60), false);
  assert.ok((many.match(/运行日志/g)?.length ?? 0) > 20, many);
  for (let i = 1; i <= 60; i++) assert.match(many, new RegExp(`tool-${i}\\b`));
  const huge = guideText(tools(500), false);
  assert.match(huge, /500 tools in total.*tool-1, .* and more$/s);
  for (const s of [few, many, huge]) assert.ok(s.length <= 2000, String(s.length));
});

it('the catalog states only the purpose and whether it can write, one line however many actions there are; th list shows the actions (D-111)', () => {
  const actions = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`do-${i}`, { access: 'read' }]));
  const of = (name: string, more: object) =>
    ({ name, description: '说明', actions: { ...actions, ...more } }) as unknown as Tool;
  const all = [of('look', {}), of('edit', { change: { access: 'write' } })];
  for (const front of [true, false])
    assert.ok(guideText(all, front).endsWith('\n- look: 说明 (read-only)\n- edit: 说明 (reads and writes)'));
  assert.match(listText(all), /^look: 说明 \(do-0, .*do-29\)\nedit: .*do-29, change \(write\)\)$/);
});
