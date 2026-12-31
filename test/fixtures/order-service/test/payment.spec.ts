import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ORDERS, type Order } from '../src/orders.ts';
import { pay } from '../src/payment.ts';

test('sends the order ID with the payment and returns what the payment service says', async (t) => {
  let got: { orderId?: string } = {};
  t.mock.method(globalThis, 'fetch', async (_url: string, init: { body: string }) => {
    got = JSON.parse(init.body);
    return Response.json({ orderId: got.orderId, status: 'paid' });
  });
  const receipt = await pay(ORDERS[0] as Order, 'http://payment.test');
  assert.equal(got.orderId, 'ORD-0001');
  assert.equal(receipt.status, 'paid');
});
