// D-109: whether the configuration changed is decided by comparing this form. If it is wrong, a changed setting does
// not take effect, or everything reconnects for no reason.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { canonical } from './applied.ts';

it('key order and undefined values make no difference; any changed value does, and so does list order', () => {
  const base = { port: 1, name: 'a', on: true, in: { x: 1, y: null }, list: ['a', 'b'] };
  assert.equal(canonical(base), canonical({ list: ['a', 'b'], in: { y: null, x: 1 }, on: true, name: 'a', port: 1 }));
  assert.equal(canonical(base), canonical({ ...base, more: undefined }));
  for (const other of [
    ...[{ port: 2 }, { name: 'b' }, { on: false }, { in: { x: 2, y: null } }, { in: { x: 1 } }],
    ...[{ list: ['b', 'a'] }, { list: [] }, { list: {} }],
  ])
    assert.notEqual(canonical(base), canonical({ ...base, ...other }), JSON.stringify(other));
});
