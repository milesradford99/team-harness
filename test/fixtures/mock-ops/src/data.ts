// Demo data: feature flags, logs and releases of each service. A restart resets it.

export interface LogLine {
  at: string;
  level: 'info' | 'error';
  message: string;
}

export interface Release {
  version: string;
  by: string;
  at: string;
}

export interface Service {
  flags: Record<string, boolean>;
  logs: LogLine[];
  releases: Release[];
}

const line = (at: string, level: LogLine['level'], message: string): LogLine => ({ at, level, message });

export const seed = (): Record<string, Service> => ({
  'order-service': {
    flags: { 'new-order-list': true },
    logs: [
      line('2026-12-22T02:10:03Z', 'info', 'GET /orders page=1 pageSize=10 200'),
      line(
        '2026-12-22T02:14:41Z',
        'error',
        'POST /orders/ORD-0012/pay 502 payment service returned 400: invalid request',
      ),
    ],
    releases: [{ version: '2026.12.18', by: 'dev-dan', at: '2026-12-18T06:00:00Z' }],
  },
  'payment-service': {
    flags: { 'refund-v2': false },
    logs: [
      line('2026-12-22T02:12:20Z', 'info', 'charged order=ORD-0001 amountCents=10'),
      line(
        '2026-12-22T02:14:41Z',
        'error',
        'invalid request: json: cannot unmarshal number 14.07 into Go struct field ChargeRequest.amount of type int64',
      ),
    ],
    releases: [{ version: '1.8.2', by: 'dev-dan', at: '2026-12-15T09:30:00Z' }],
  },
});
