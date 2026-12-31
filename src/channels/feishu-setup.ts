// Creates the Feishu app, or adds permissions to an existing one, in one step: Feishu gives a link, the person confirms
// in the browser, and the app's ID and secret are handed back.
// Feishu sets up permissions, events, callbacks and the long connection from feishu-needs.ts, so there is no clicking
// through the Open Platform.
// Who confirmed is handed back too (their open_id in this app), so the installer need not look up their own id in a
// group.
// Documentation: https://open.feishu.cn/document/mcp_open_tools/integrating-agents-with-feishu/overview
import * as lark from '@larksuiteoapi/node-sdk';
import { tr } from '../lang/index.ts';
import { FEISHU_CALLBACK, FEISHU_EVENT, FEISHU_NEEDS } from './feishu-needs.ts';

export interface FeishuApp {
  appId: string;
  appSecret: string;
  /** The Open Platform address; Feishu is the default and not written. */
  domain?: string;
  /** The person who confirmed. */
  openId?: string;
}

export interface FeishuAppRequest {
  /** Adds permissions to this app; without it a new app is created. */
  appId?: string;
  /** The name of the new app, which can still be changed on the page. */
  name: string;
  signal: AbortSignal;
  /** The link is ready and valid until until. */
  onLink(url: string, until: number): void;
}

export const LARK_DOMAIN = 'https://open.larksuite.com';

const REASONS: Record<string, string> = {
  access_denied: tr`Canceled on the Feishu page.`,
  expired_token: tr`The link expired without a confirmation.`,
};

export async function requestFeishuApp(o: FeishuAppRequest): Promise<FeishuApp> {
  const { appId, name, signal } = o;
  try {
    const r = await lark.registerApp({
      signal,
      source: 'team-harness',
      ...(appId
        ? { appId }
        : {
            createOnly: true,
            appPreset: {
              name,
              desc: tr`A shared AI agent for the team. Mention it in a thread to query code, investigate problems and open PRs`,
            },
          }),
      addons: {
        // Only what the service uses, not the platform's default set.
        preset: false,
        scopes: { tenant: FEISHU_NEEDS.map((n) => n.scope) },
        events: { items: { tenant: [FEISHU_EVENT] } },
        callbacks: { items: [FEISHU_CALLBACK] },
      },
      onQRCodeReady: ({ url, expireIn }) => o.onLink(url, Date.now() + expireIn * 1000),
    });
    const { open_id: openId, tenant_brand: brand } = r.user_info ?? {};
    return {
      appId: r.client_id,
      appSecret: r.client_secret,
      ...(brand === 'lark' ? { domain: LARK_DOMAIN } : {}),
      ...(openId ? { openId } : {}),
    };
  } catch (e) {
    const { code = '', message } = e as Error & { code?: string };
    throw new Error(REASONS[code] ?? tr`Feishu could not create the app: ${message}`);
  }
}
