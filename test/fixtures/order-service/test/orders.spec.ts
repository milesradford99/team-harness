import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listOrders, ORDERS } from '../src/orders.ts';

test('newest orders first', () => {
  const { items } = listOrders(ORDERS, 1, 10);
  assert.equal(items[0]?.id, 'ORD-0045');
  for (let i = 1; i < items.length; i++) {
    assert.ok((items[i - 1] as { createdAt: string }).createdAt >= (items[i] as { createdAt: string }).createdAt);
  }
});

test('total is the number of orders', () => {
  assert.equal(listOrders(ORDERS, 1, 10).total, 45);
});

test('a page past the end is empty', () => {
  const p = listOrders(ORDERS, 99, 10);
  assert.deepEqual(p.items, []);
  assert.equal(p.hasMore, false);
});
