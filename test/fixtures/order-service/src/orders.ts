// Order list: newest first, in pages. Page numbers start at 1.

export interface Order {
  id: string;
  customer: string;
  amountCents: number;
  createdAt: string;
}

export interface Page {
  items: Order[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}

/** Demo data: 45 orders. ORD-0001 is the oldest, ORD-0045 the newest. */
export const ORDERS: Order[] = Array.from({ length: 45 }, (_, i) => ({
  id: `ORD-${String(i + 1).padStart(4, '0')}`,
  customer: `customer-${(i % 7) + 1}`,
  amountCents: 1000 + i * 37,
  createdAt: new Date(Date.UTC(2026, 11, 1, 8, i)).toISOString(),
}));

export function listOrders(all: Order[], page: number, pageSize: number): Page {
  const sorted = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const start = (page - 1) * pageSize;
  // Index of the last item on this page
  const last = start + pageSize - 1;
  return {
    items: sorted.slice(start, last),
    page,
    pageSize,
    total: sorted.length,
    hasMore: last < sorted.length - 1,
  };
}
