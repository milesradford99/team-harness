// Asks Feishu directly with the app's ID and secret, without a long connection: whether the setup is right, which
// permissions are missing, which groups the bot is in, and who is in them.
// Used by the setup wizard, the admin console and doctor; the service sends and receives messages in feishu.ts.
import * as lark from '@larksuiteoapi/node-sdk';
import type { Identity } from '../contracts/index.ts';
import { FeishuApi } from './feishu-api.ts';
import { mentionContent } from './feishu-format.ts';
import { DEFAULT_TUNING, FeishuHttp, SILENT } from './feishu-http.ts';
import { FEISHU_CALLBACK, FEISHU_EVENT, FEISHU_NEEDS, type FeishuNeed } from './feishu-needs.ts';

export interface FeishuCredentials {
  appId: string;
  appSecret: string;
  domain?: string;
}

/** How the app is set up. */
export interface FeishuReport {
  /** Wrong credentials, no bot capability, or no connection: then nothing below was checked. */
  problem?: string;
  /** The name of the bot. */
  bot: string;
  needs: (FeishuNeed & { granted: boolean })[];
  /**
   * Whether the event for receiving messages and the callback for card clicks are subscribed; undefined without the
   * permission to check.
   */
  event: boolean | undefined;
  callback: boolean | undefined;
}

export interface FeishuGroup {
  /** An id starting with oc_. */
  id: string;
  name: string;
  external: boolean;
}

const has = (granted: Set<string>, n: FeishuNeed) => [n.scope, ...(n.or ?? [])].some((s) => granted.has(s));

export class FeishuOffice {
  readonly #api: FeishuApi;
  readonly #o: FeishuCredentials;

  constructor(o: FeishuCredentials) {
    this.#o = o;
    const { appId, appSecret, domain = 'https://open.feishu.cn' } = o;
    const client = new lark.Client({ appId, appSecret, domain, logger: SILENT });
    // Someone is waiting at the page: does not retry, so they hear sooner.
    this.#api = new FeishuApi(new FeishuHttp(client, { ...DEFAULT_TUNING, retries: 0 }));
  }

  async report(): Promise<FeishuReport> {
    const none = { bot: '', needs: [], event: undefined, callback: undefined };
    try {
      const [bot, granted, subscribed] = await Promise.all([
        this.#api.bot(),
        this.#api.scopes(),
        this.#api.subscriptions(this.#o.appId).catch(() => undefined),
      ]);
      return {
        bot: bot.name,
        needs: FEISHU_NEEDS.map((n) => ({ ...n, granted: has(granted, n) })),
        event: subscribed?.events.includes(FEISHU_EVENT),
        callback: subscribed?.callbacks.includes(FEISHU_CALLBACK),
      };
    } catch (e) {
      return { ...none, problem: (e as Error).message };
    }
  }

  async groups(): Promise<FeishuGroup[]> {
    const ids = await this.#api.chats();
    const all = await Promise.all(
      ids.map((id) =>
        this.#api.chat(id).then(
          (c): FeishuGroup => ({ id, ...c }),
          () => undefined,
        ),
      ),
    );
    return all.filter((g) => g !== undefined);
  }

  async members(group: string): Promise<Identity[]> {
    return [...(await this.#api.members(group, 'union_id'))].map(([id, name]) => ({ channel: 'feishu', id, name }));
  }

  /** Adds another bot to a group this one is already in. */
  invite = (group: string, app: string): Promise<void> => this.#api.addMembers(group, [app], 'app_id');

  /** Creates a group in topic mode with this person (union_id) in it and returns the group's id. */
  createGroup = (name: string, unionId: string): Promise<string> => this.#api.createChat(name, unionId);

  /**
   * Messages the person who just confirmed and returns their union_id. Feishu only hands back the open_id for this app,
   * so this mentions them and reads the union_id from that message;
   * if the message arrives, they are also within the app's availability scope. If Feishu does not give it this is
   * undefined, and they pick themselves from the list.
   */
  async greet(openId: string, text: string): Promise<string | undefined> {
    const id = await this.#api.sendTo(openId, 'post', mentionContent([openId], text), 'open_id');
    const [m] = await this.#api.message(id, 'union_id');
    const who = m?.mentions?.[0]?.id;
    return typeof who === 'string' && who.startsWith('on_') ? who : undefined;
  }
}

/** Opens a group in the Feishu client. */
export const feishuGroupLink = (group: string, domain?: string) =>
  `https://applink.${domain?.includes('larksuite') ? 'larksuite.com' : 'feishu.cn'}/client/chat/open?openChatId=${encodeURIComponent(group)}`;

/** The app's permission page on the Open Platform, with the missing permissions already selected. */
export const feishuScopesPage = (o: { appId: string; domain?: string }, scopes: string[]) =>
  `${o.domain ?? 'https://open.feishu.cn'}/app/${o.appId}/auth?q=${encodeURIComponent(scopes.join(','))}&op_from=openapi&token_type=tenant`;
