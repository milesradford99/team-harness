// D-96, D-101: runs older than 7 days are not in the list; opened from the run records, their buttons still work.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { find, listed, S } from './page/state.ts';
import type { Detail } from './protocol.ts';

it('the open item is found even when it is not in the list; in the three-column view, falling back to the first item still works', () => {
  const item = { id: 'reply:1', kind: 'failed', title: '每日汇总', line: '', basis: 1, place: '', at: 0, buttons: [] };
  S.list = { items: [] } as unknown as typeof S.list;
  S.detail = { ...item, lines: [], panels: [], words: [], answer: '', open: false, html: '' } as Detail;
  assert.equal(find('reply:1'), S.detail);
  assert.equal(find('reply:2'), undefined);
  assert.equal(listed('reply:1'), undefined);
});
