// The half of the Feishu mock that manages apps, for the setup wizard and the admin console: one-click app creation
// (two registration steps), an app's permissions and subscriptions, which groups the bot is in, and creating groups.
// The half for the brain's messages is in mock-feishu.ts.
import { FEISHU_CALLBACK, FEISHU_EVENT, FEISHU_NEEDS } from '../../src/channels/index.ts';
import { plainId } from './mock-feishu-apps.ts';

export interface FeishuAdmin {
  /** Group members: chat_id → [open_id, name]. */
  readonly members: Map<string, [string, string][]>;
  readonly names: Map<string, string>;
  /** Which bots are in a group; for groups not listed, all of them are. */
  readonly botsIn: Map<string, string[]>;
}

export class MockFeishuAdmin {
  /** The open_id of whoever confirms; empty until someone does, and every poll gets "still waiting". */
  confirmedBy: string | undefined;
  /** Permissions still missing after the next confirmation; events are not subscribed either. Cleared after one use. */
  lacks: string[] = [];
  /** Clicked Cancel. */
  denied = false;
  /** The App ID received when adding permissions to an existing app; empty for a new app. */
  readonly asked: (string | undefined)[] = [];
  scopes = new Set(FEISHU_NEEDS.map((n) => n.scope));
  events = [FEISHU_EVENT];
  /** The wikis the app can see. */
  spaces: string[] = [];
  callbacks = [FEISHU_CALLBACK];
  #app: { id: string; secret: string };
  readonly #world: FeishuAdmin;

  constructor(world: FeishuAdmin, app: { id: string; secret: string }) {
    this.#world = world;
    this.#app = app;
  }

  /** The next one-click creation makes this app. */
  next(app: { id: string; secret: string }) {
    this.#app = app;
  }

  /** The ones without a tenant token: registering an app. body is a form. */
  register(body: string, base: string): unknown {
    const q = new URLSearchParams(body);
    if (q.get('action') === 'begin') {
      return {
        device_code: 'mock-device',
        user_code: 'MOCK-CODE',
        verification_uri: `${base}/confirm`,
        verification_uri_complete: `${base}/confirm?user_code=MOCK-CODE`,
        expires_in: 600,
        interval: 1,
      };
    }
    if (this.denied) return { error: 'access_denied' };
    if (!this.confirmedBy) return { error: 'authorization_pending' };
    const { id, secret } = this.#app;
    // Once confirmed, the app has all the requested permissions and subscriptions.
    this.scopes = new Set(FEISHU_NEEDS.map((n) => n.scope).filter((x) => !this.lacks.includes(x)));
    this.events = this.lacks.length ? [] : [FEISHU_EVENT];
    this.callbacks = [FEISHU_CALLBACK];
    this.lacks = [];
    return { client_id: id, client_secret: secret, user_info: { open_id: this.confirmedBy, tenant_brand: 'feishu' } };
  }

  /** appId: which app is asking. */
  api(method: string, path: string, j: Record<string, unknown>, appId = this.#app.id): unknown {
    if (path === '/open-apis/application/v6/scopes') {
      const all = FEISHU_NEEDS.map((n) => ({ scope_name: n.scope, grant_status: this.scopes.has(n.scope) ? 1 : 2 }));
      return { code: 0, data: { scopes: all } };
    }
    const app = `/open-apis/application/v6/applications/${appId}`;
    if (path === app) {
      return { code: 0, data: { app: { callback_info: { subscribed_callbacks: this.callbacks } } } };
    }
    if (path === `${app}/app_versions`) {
      const event_infos = this.events.map((event_type) => ({ event_type }));
      return { code: 0, data: { items: [{ status: 1, event_infos }], has_more: false } };
    }
    if (path === '/open-apis/wiki/v2/spaces')
      return { code: 0, data: { items: this.spaces.map((name) => ({ name })) } };
    if (path === '/open-apis/im/v1/chats' && method === 'GET') {
      const { members, botsIn } = this.#world;
      const mine = [...members.keys()].filter((id) => botsIn.get(id)?.includes(appId) !== false);
      return { code: 0, data: { items: mine.map((chat_id) => ({ chat_id })), has_more: false } };
    }
    if (path === '/open-apis/im/v1/chats' && method === 'POST') {
      const id = `oc_new${this.#world.members.size}`;
      this.#world.members.set(
        id,
        (j.user_id_list as string[]).map((u) => [plainId(u), plainId(u)]),
      );
      this.#world.names.set(id, String(j.name));
      return { code: 0, data: { chat_id: id } };
    }
    return undefined;
  }
}
