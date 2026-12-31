// The few Feishu Open Platform APIs the service uses. See feishu-http.ts for sending, timeouts and retries.
// Replies carry a uuid, by which Feishu removes duplicates for an hour, so retrying a reply that was sent but whose
// response was lost does not post it twice.
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { tr } from '../lang/index.ts';
import { FeishuApiError, type FeishuHttp, NO_PERMISSION } from './feishu-http.ts';

/**
 * Which id is used for people. union_id is the same for all bots, and members, permissions and approvals only use it
 * (D-88). open_id differs per app and
 * is only used where Feishu does not give a union_id: who said what in message history, mentioning people in cards, and
 * who confirmed during setup.
 */
export type PersonId = 'union_id' | 'open_id';

/** One item in a message list (field names follow the Feishu documentation). */
export interface ApiMessage {
  message_id: string;
  root_id?: string;
  thread_id?: string;
  /** Position in the thread: replies start at 0, and the first message of the thread is -1. */
  thread_message_position?: string;
  chat_id?: string;
  /** For messages inside a merged forward: the id of the outer message. */
  upper_message_id?: string;
  msg_type: string;
  create_time: string;
  deleted?: boolean;
  /** sender_name is the sender's name, only given when asked for (see ASKED). */
  sender: { id: string; id_type?: string; sender_type: string; sender_name?: string };
  body?: { content: string };
  mentions?: { key: string; id: string | { open_id?: string }; name?: string }[];
}

/**
 * Two extras to ask for when reading messages: the card as it was sent, since its text is often replaced or cut off
 * otherwise; and the sender's name, which is not in the web documentation yet but is in the official SDK 1.78.
 */
const ASKED = { card_msg_content_type: 'user_card_content', with_sender_name: true };

/** How long uploading a file may take: 30 MB needs a while on a slow network. */
const UPLOAD_MS = 60_000;
/**
 * How long to wait for the position of the latest message in a thread: a card waits for it before being sent, and
 * without it the link merely opens at the top.
 */
const POSITION_MS = 2000;

export class FeishuApi {
  readonly #http: FeishuHttp;

  constructor(http: FeishuHttp) {
    this.#http = http;
  }

  /** The bot itself: telling whether a message mentions it needs its open_id. */
  async bot(): Promise<{ openId: string; name: string }> {
    const r = await this.#http.call<never>('GET', '/open-apis/bot/v3/info');
    const { open_id: openId, app_name: name = '' } = (r.bot ?? {}) as { open_id?: string; app_name?: string };
    if (!openId)
      throw new Error(tr`Feishu did not return the bot's open_id. Check that the bot capability is added to the app.`);
    return { openId, name };
  }

  /**
   * Replies to a message inside its thread, starting a thread if there is none; with inThread set to false it only
   * quotes the message. Returns the ids of the new message and the thread.
   */
  async reply(messageId: string, msgType: string, content: string, inThread = true) {
    // Retries of the same reply use the same uuid.
    const uuid = randomUUID();
    type Sent = { message_id: string; thread_id?: string };
    const r = await this.#http.call<Sent>('POST', `/open-apis/im/v1/messages/${messageId}/reply`, {
      data: { msg_type: msgType, content, reply_in_thread: inThread, uuid },
    });
    return { id: r.data?.message_id ?? '', thread: r.data?.thread_id };
  }

  /** An attachment of a message, streamed as it arrives. Not retried: the caller has an overall time limit. */
  resource(messageId: string, key: string, type: 'image' | 'file', signal: AbortSignal): Promise<Readable> {
    const url = `/open-apis/im/v1/messages/${messageId}/resources/${encodeURIComponent(key)}`;
    return this.#http.stream(url, { type }, signal);
  }

  /**
   * Uploads an image or a file and returns its key. Nobody can see an upload that was never sent, so it is safe to
   * retry.
   */
  async upload(kind: 'image' | 'file', fields: Record<string, string>, data: Buffer): Promise<string> {
    const r = await this.#http.call<Record<string, string>>('POST', `/open-apis/im/v1/${kind}s`, {
      // The SDK only accepts plain objects and turns them into a form based on this header, as its own upload methods
      // do.
      data: { ...fields, [kind]: data },
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: UPLOAD_MS,
    });
    const key = r.data?.[`${kind}_key`];
    if (!key) throw new Error(tr`Feishu did not return an id for the file.`);
    return key;
  }

  /** Adds an emoji reaction to a message (only to show it was received; not retried on failure). */
  async react(messageId: string, emoji: string) {
    await this.#http.call('POST', `/open-apis/im/v1/messages/${messageId}/reactions`, {
      data: { reaction_type: { emoji_type: emoji } },
      retry: false,
    });
  }

  /**
   * Messages a person privately, or posts to a group or private chat directly (chat_id). Throws if the person is
   * outside the app's availability scope.
   */
  async sendTo(to: string, msgType: string, content: string, kind: PersonId | 'chat_id' = 'union_id') {
    const uuid = randomUUID();
    const r = await this.#http.call<{ message_id: string }>('POST', '/open-apis/im/v1/messages', {
      params: { receive_id_type: kind },
      data: { receive_id: to, msg_type: msgType, content, uuid },
    });
    return r.data?.message_id ?? '';
  }

  /** Replaces an ordinary card message entirely. */
  async patchCard(messageId: string, json: string, retry: boolean) {
    await this.#http.call('PATCH', `/open-apis/im/v1/messages/${messageId}`, { data: { content: json }, retry });
  }

  /** Creates a card entity and returns its id, which is then sent as a message. */
  async createCard(json: string): Promise<string> {
    const r = await this.#http.call<{ card_id: string }>('POST', '/open-apis/cardkit/v1/cards', {
      data: { type: 'card_json', data: json },
    });
    if (!r.data?.card_id) throw new Error(tr`Feishu did not return an id for the card entity.`);
    return r.data.card_id;
  }

  /** Updates a card entity entirely. */
  async updateCard(cardId: string, json: string, sequence: number, retry: boolean) {
    const data = { card: { type: 'card_json', data: json }, sequence, uuid: randomUUID() };
    await this.#http.call('PUT', `/open-apis/cardkit/v1/cards/${cardId}`, { data, retry });
  }

  /** Updates a single text element with its full text; the client types out the added part. */
  async streamText(cardId: string, elementId: string, content: string, sequence: number) {
    const url = `/open-apis/cardkit/v1/cards/${cardId}/elements/${elementId}/content`;
    await this.#http.call('PUT', url, { data: { content, sequence, uuid: randomUUID() }, retry: false });
  }

  /**
   * Messages in a thread or in a group's main chat, at most 50 per page. The main chat only has the first message of
   * each thread, not the replies. endTime is in seconds and not supported for threads.
   */
  async messages(
    kind: 'thread' | 'chat',
    id: string,
    order: 'asc' | 'desc',
    pageSize: number,
    pageToken?: string,
    endTime?: number,
  ): Promise<{ items: ApiMessage[]; next: string | undefined }> {
    const r = await this.#http.call<{ items?: ApiMessage[]; has_more?: boolean; page_token?: string }>(
      'GET',
      '/open-apis/im/v1/messages',
      {
        params: {
          container_id_type: kind,
          container_id: id,
          sort_type: order === 'asc' ? 'ByCreateTimeAsc' : 'ByCreateTimeDesc',
          page_size: pageSize,
          ...ASKED,
          ...(pageToken ? { page_token: pageToken } : {}),
          ...(endTime ? { end_time: endTime } : {}),
        },
      },
    );
    return { items: r.data?.items ?? [], next: r.data?.has_more ? r.data.page_token : undefined };
  }

  /** The position of the latest message in a thread. Not retried. */
  async lastPosition(threadId: string): Promise<number | undefined> {
    const r = await this.#http.call<{ items?: ApiMessage[] }>('GET', '/open-apis/im/v1/messages', {
      params: {
        ...{ container_id_type: 'thread', container_id: threadId },
        ...{ sort_type: 'ByCreateTimeDesc', page_size: 1 },
      },
      timeout: POSITION_MS,
      retry: false,
    });
    const at = String(r.data?.items?.[0]?.thread_message_position ?? '');
    return /^-?\d+$/.test(at) ? Number(at) : undefined;
  }

  /**
   * Looks up a message by id; a merged forward comes back with every message in it. people: which kind of id to use for
   * people.
   */
  async message(messageId: string, people: PersonId = 'open_id'): Promise<ApiMessage[]> {
    const r = await this.#http.call<{ items?: ApiMessage[] }>('GET', `/open-apis/im/v1/messages/${messageId}`, {
      params: { user_id_type: people, ...ASKED },
    });
    return r.data?.items ?? [];
  }

  /**
   * The group's name and whether it is external (has people from other companies). If the platform does not say whether
   * it is external, this counts as not found.
   */
  async chat(chatId: string): Promise<{ name: string; external: boolean }> {
    type Chat = { name?: string; external?: boolean };
    const { data: c } = await this.#http.call<Chat>('GET', `/open-apis/im/v1/chats/${chatId}`);
    if (typeof c?.external !== 'boolean') throw new Error(tr`Feishu did not say whether group ${chatId} is external.`);
    return { name: c.name || chatId, external: c.external };
  }

  /** Ids and names of group members. */
  async members(chatId: string, kind: PersonId): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    let token: string | undefined;
    do {
      const r = await this.#http.call<{
        items?: { member_id: string; name: string }[];
        has_more?: boolean;
        page_token?: string;
      }>('GET', `/open-apis/im/v1/chats/${chatId}/members`, {
        params: { member_id_type: kind, page_size: 100, ...(token ? { page_token: token } : {}) },
      });
      for (const m of r.data?.items ?? []) out.set(m.member_id, m.name);
      token = r.data?.has_more ? r.data.page_token : undefined;
    } while (token);
    return out;
  }

  /** The permissions the app currently has. */
  async scopes(): Promise<Set<string>> {
    const r = await this.#http.call<{ scopes?: { scope_name: string; grant_status: number }[] }>(
      'GET',
      '/open-apis/application/v6/scopes',
    );
    return new Set((r.data?.scopes ?? []).filter((s) => s.grant_status === 1).map((s) => s.scope_name));
  }

  /**
   * The events (as of the latest published version) and callbacks the app subscribes to. Needs
   * application:application:self_manage.
   */
  async subscriptions(appId: string): Promise<{ events: string[]; callbacks: string[] }> {
    const url = `/open-apis/application/v6/applications/${appId}`;
    const params = { lang: 'zh_cn' };
    const [app, versions] = await Promise.all([
      this.#http.call<{ app?: { callback_info?: { subscribed_callbacks?: string[] } } }>('GET', url, { params }),
      this.#http.call<{ items?: { status: number; event_infos?: { event_type: string }[] }[] }>(
        'GET',
        `${url}/app_versions`,
        { params: { ...params, page_size: 10 } },
      ),
    ]);
    const live = versions.data?.items?.find((v) => v.status === 1);
    return {
      events: (live?.event_infos ?? []).map((e) => e.event_type),
      callbacks: app.data?.app?.callback_info?.subscribed_callbacks ?? [],
    };
  }

  /** The groups the bot is in. */
  async chats(): Promise<string[]> {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.#http.call<{ items?: { chat_id: string }[]; has_more?: boolean; page_token?: string }>(
        'GET',
        '/open-apis/im/v1/chats',
        { params: { page_size: 100, ...(token ? { page_token: token } : {}) } },
      );
      out.push(...(r.data?.items ?? []).map((c) => c.chat_id));
      token = r.data?.has_more ? r.data.page_token : undefined;
    } while (token);
    return out;
  }

  /**
   * Adds people or bots to a group, done by this app, which is already in it; those already there are not an error. At
   * most 50 people or 5 bots at a time, so larger numbers are split up.
   */
  async addMembers(chatId: string, ids: string[], kind: PersonId | 'app_id') {
    const max = kind === 'app_id' ? 5 : 50;
    for (let i = 0; i < ids.length; i += max) {
      type Left = Record<'invalid_id_list' | 'not_existed_id_list' | 'pending_approval_id_list', string[] | undefined>;
      const r = await this.#http
        .call<Left>('POST', `/open-apis/im/v1/chats/${chatId}/members`, {
          params: { member_id_type: kind },
          data: { id_list: ids.slice(i, i + max) },
        })
        .catch((e) => {
          if (!(e instanceof FeishuApiError) || !NO_PERMISSION.has(e.code)) throw e;
          throw new Error(
            tr`The Feishu app is missing the permission im:chat.members:write_only. Enable it on the Feishu Open Platform, or add them to the group by hand.`,
          );
        });
      const bad = [...(r.data?.invalid_id_list ?? []), ...(r.data?.not_existed_id_list ?? [])];
      if (bad.length)
        throw new Error(tr`They are outside the app's availability scope. Add them to the group by hand.`);
      if (r.data?.pending_approval_id_list?.length)
        throw new Error(
          tr`This group requires approval to join. The request was submitted; try again once the group owner or an admin approves it.`,
        );
    }
  }

  /**
   * Creates a group where every message starts its own thread, adds this person as the group owner, and makes the bot
   * an admin, so adding people or changing settings later does not need the bot. The API cannot create a "topic group",
   * but it can create a group in "topic mode", which works the same.
   */
  async createChat(name: string, owner: string): Promise<string> {
    const r = await this.#http.call<{ chat_id: string }>('POST', '/open-apis/im/v1/chats', {
      params: { user_id_type: 'union_id', set_bot_manager: true, uuid: randomUUID() },
      data: { name, owner_id: owner, user_id_list: [owner], group_message_type: 'thread' },
    });
    if (!r.data?.chat_id) throw new Error(tr`Feishu did not return an id for the new group.`);
    return r.data.chat_id;
  }
}
