// HTTP entry point: GET /orders?page=1&pageSize=20 lists orders, POST /orders/<order ID>/pay starts a payment.
import { createServer } from 'node:http';
import { listOrders, ORDERS } from './orders.ts';
import { pay } from './payment.ts';

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/orders') {
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 20) || 20));
    return json(200, listOrders(ORDERS, page, pageSize));
  }
  const id = /^\/orders\/([\w-]+)\/pay$/.exec(url.pathname)?.[1];
  const order = ORDERS.find((o) => o.id === id);
  if (req.method !== 'POST' || !order) return json(404, { error: 'not found' });
  try {
    return json(200, await pay(order));
  } catch (e) {
    return json(502, { error: (e as Error).message });
  }
});

server.listen(Number(process.env.PORT ?? 3000));
