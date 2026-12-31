// Tenant tokens of a custom Feishu app (D-79): exchanged for the App ID and App Secret, valid for two hours, renewed
// shortly before they expire.
// API: https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal
// .
// A token carries all permissions of the app; there are no read-only tokens or tokens for a single document. What can
// be done depends on the routes in the settings, and which documents can be seen depends on the wikis the app was added
// to.
import { createHash } from 'node:crypto';
import { tr } from '../lang/index.ts';
import type { TokenIssuer } from './github-app.ts';
import { Kept } from './kept.ts';

const PATH = '/auth/v3/tenant_access_token/internal';
const TIMEOUT_MS = 15_000;
/** Feishu only gives a new one when less than half an hour is left, so this margin is shorter. */
const RENEW_MS = 10 * 60_000;

/** api is like https://open.feishu.cn/open-apis; secret is fetched every time, so changing it needs no restart. */
export function createFeishuApp(o: { api: string; id: string; secret: () => string | undefined }): TokenIssuer {
  const tokens = new Kept<string>();

  const ask = async (secret: string) => {
    const r = await fetch(`${o.api}${PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: o.id, app_secret: secret }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((e: Error & { cause?: Error }) => {
      throw new Error(tr`Cannot connect to ${o.api}: ${e.cause?.message || e.message}`);
    });
    const said = (await r.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    // The status can be 200 even for errors, so look at code.
    if (said.code !== 0 || !said.tenant_access_token)
      throw new Error(
        tr`Feishu did not issue a token; check the App ID and App Secret (${said.code ?? r.status} ${said.msg ?? tr`no explanation`})`,
      );
    return { value: said.tenant_access_token, until: Date.now() + (said.expire ?? 0) * 1000 - RENEW_MS };
  };

  return {
    async token() {
      const secret = o.secret();
      if (!secret) throw new Error(tr`The App Secret of the Feishu app is not set`);
      return tokens.get(createHash('sha256').update(secret).digest('hex'), () => ask(secret));
    },
  };
}
