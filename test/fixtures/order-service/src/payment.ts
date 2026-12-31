// Charges an order through the payment service. PAYMENT_URL sets its address.
import type { Order } from './orders.ts';

export interface Receipt {
  orderId: string;
  status: string;
}

export async function pay(
  order: Order,
  baseUrl = process.env.PAYMENT_URL ?? 'http://127.0.0.1:8080',
): Promise<Receipt> {
  const res = await fetch(`${baseUrl}/payments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Orders are stored in cents; convert to yuan for the outside
    body: JSON.stringify({ orderId: order.id, amount: order.amountCents / 100 }),
  });
  if (!res.ok) throw new Error(`payment service returned ${res.status}: ${(await res.text()).trim()}`);
  return (await res.json()) as Receipt;
}
