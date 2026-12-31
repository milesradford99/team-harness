// D-98: approving, rejecting and stopping have no keyboard shortcut, because a wrong key press cannot be taken back.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { InboxItem } from '../../contracts/index.ts';
import { buttonsOf } from './list.ts';
import { S } from './state.ts';

/** The buttons of an item in a wide window that have a key, as value to key. */
function keysOf(kind: InboxItem['kind'], values: string[]): Record<string, string> {
  S.wide = true;
  const buttons = values.map((value) => ({ label: value, value }));
  const item = { id: '1', kind, title: '', line: '', basis: 1, place: '', at: 0, buttons } as unknown as InboxItem;
  const found = buttonsOf(item, false).map((b) => [/data-press="([^"]*)"/.exec(b)?.[1], /data-key="(.)"/.exec(b)?.[1]]);
  return Object.fromEntries(found.filter(([, key]) => key));
}

it('approving, rejecting and stopping have no key; trying again and "Got it" do', () => {
  assert.deepEqual(keysOf('approve', ['ok', 'no', 'stop']), {});
  assert.deepEqual(keysOf('confirm', ['ok', 'no', 'delete']), {});
  assert.equal(keysOf('failed', ['retry']).retry, 'r');
  assert.equal(keysOf('result', []).seen, 'e');
});
