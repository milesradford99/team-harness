// Mock Claude sign-in service: platform.claude.com exchanges and renews credentials, and api.anthropic.com looks up the
// account. Accepts only requests the official program really sends.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const GOOD_CODE = 'good-code#state';
/** Another person's account, with a different email and credentials. */
export const SECOND_CODE = 'second-code#state';
const codeOf = (whole: string) => whole.split('#')[0];

export class MockClaudeLogin {
  /** Requests received, as `host path`; credential exchanges as `host grant_type`. */
  readonly seen: string[] = [];
  /** What percentage of the 5-hour quota is used; it resets in two hours. */
  used = 59;
  readonly #server = createServer(async (q, r) => {
    let body = '';
    for await (const d of q) body += d;
    const { host = '' } = q.headers;
    r.setHeader('content-type', 'application/json');
    const organization = {
      uuid: '11111111-1111-4111-8111-111111111111',
      name: 'Acme',
      organization_type: 'claude_max',
    };
    const { code, grant_type: grant } = q.url === '/v1/oauth/token' ? JSON.parse(body) : {};
    const second = code === codeOf(SECOND_CODE) || !!q.headers.authorization?.endsWith('-second');
    const email = second ? 'second@example.com' : 'bot@example.com';
    const uuid = `22222222-2222-4222-8222-22222222222${second ? 3 : 2}`;
    const account = { uuid, email_address: email, email };
    if (q.url === '/v1/oauth/token') {
      this.seen.push(`${host} ${grant}`);
      if (code !== undefined && ![GOOD_CODE, SECOND_CODE].map(codeOf).includes(code)) r.statusCode = 400;
      const access = `sk-ant-oat01-${second ? 'second' : grant}`;
      const token = { token_type: 'Bearer', access_token: access, refresh_token: 'sk-ant-ort01-next' };
      const scope = 'user:inference user:profile';
      const good = { ...token, expires_in: 28_800, refresh_token_expires_in: 2_592_000, scope, account, organization };
      return r.end(JSON.stringify(r.statusCode === 400 ? { error: 'invalid_grant' } : good));
    }
    this.seen.push(`${host} ${q.url}`);
    if (q.url === '/api/oauth/profile') return r.end(JSON.stringify({ account, organization }));
    if (q.url === '/api/oauth/usage') {
      const at = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();
      return r.end(
        JSON.stringify({
          five_hour: { utilization: this.used, resets_at: at(2) },
          seven_day: { utilization: 38, resets_at: at(90) },
          seven_day_opus: { utilization: 12, resets_at: at(90) },
          seven_day_sonnet: null,
        }),
      );
    }
    r.statusCode = 404;
    r.end('{}');
  });

  async start(): Promise<Record<string, string>> {
    this.#server.listen(0, '127.0.0.1');
    await once(this.#server, 'listening');
    const url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return { 'platform.claude.com': url, 'api.anthropic.com': url };
  }

  stop() {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}
