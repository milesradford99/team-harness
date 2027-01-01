// A local mock of the Feishu open platform for contract tests, scenario tests and trials (what was
// checked against the real one is in docs/evidence.md).
// Implements what the brain uses: the tenant token, the long connection address, the pbbp2 long connection (ping/pong,
// fragments, delivering again without an acknowledgement in 3 seconds), bot information, group members, fetching
// messages by thread and by chat (in pages; by chat gives only the first message of each thread), replies (opening a
// thread or only quoting, with duplicates removed by uuid), direct messages and reactions; cards: whole updates of
// ordinary cards, and creating, updating and streaming text to card entities (the sequence number must grow, and
// streaming must be on); a new card in the response to a card callback replaces the original. fail() makes the API
// fail, hang or "succeed with a lost response"; mute() makes the long connection half dead. Field names follow the
// Feishu docs: mentions[].id is an object in events and a string in message lists.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { type WebSocket, WebSocketServer } from 'ws';
import { MockFeishuAdmin } from './mock-feishu-admin.ts';
import { MockAnnouncements } from './mock-feishu-announcements.ts';
import { type App, chats, openIdIn, p2p, plainId, type Quirks, seenBy, unionId } from './mock-feishu-apps.ts';
import { type CardEntity, cardkit, type Picked, pressed, sentAgain } from './mock-feishu-cards.ts';
import { type FileData, MockFeishuFiles } from './mock-feishu-files.ts';
import { Frame, type FrameData, type Header } from './mock-feishu-frame.ts';

export const APP_ID = 'cli_a1b2c3d4e5f60718';
export const APP_SECRET = 'mock-app-secret';
const BOT_OPEN_ID = 'ou_brain';
export const BOT_NAME = 'Team Harness';
const TOKEN = 't-mock-tenant-token';

export interface FeishuMessage {
  message_id: string;
  root_id?: string;
  parent_id?: string;
  thread_id?: string;
  chat_id: string;
  msg_type: string;
  create_time: string;
  update_time: string;
  deleted: boolean;
  sender: { id: string; id_type: 'open_id' | 'app_id'; sender_type: 'user' | 'app' };
  body: { content: string };
  mentions?: { key: string; id: string; id_type: 'open_id'; name: string }[];
}

export interface Ack {
  eventId: string;
  ms: number;
  /** What a callback returns (the toast and new card of a card callback). */
  result?: { toast?: { type: string; content: string }; card?: { type: string; data: unknown } };
}

/**
 * Ways the API fails: a 500, never answering, or doing the work but losing the response (the connection is dropped).
 */
export type Fault = 'status500' | 'hang' | 'lostResponse';

interface Pending {
  t0: number;
  timer: NodeJS.Timeout;
  messageId?: string;
}

export class MockFeishu {
  readonly messages: FeishuMessage[] = [];
  readonly acks: Ack[] = [];
  readonly apiCalls: string[] = [];
  /** Group members: chat_id → [open_id, name]. */
  readonly members = new Map<string, [string, string][]>();
  /** Which apps are in a group; in groups not listed, all of them are. */
  readonly botsIn = new Map<string, string[]>();
  /** Special cases of groups; see Quirks. */
  readonly quirks: Quirks = { approvals: new Set(), cannotInvite: new Set(), silentTopics: new Set() };
  /**
   * Sender names given when reading messages: open_id → name. Unlisted ones are left out, like the old API without this
   * field.
   */
  readonly people = new Map<string, string>();
  /** What a group is called; its ID if not listed. */
  readonly names = new Map<string, string>();
  /** Groups that cannot open threads. */
  readonly noTopics = new Set<string>();
  /** App permissions, subscriptions and one-click creation. */
  readonly admin = new MockFeishuAdmin(this, { id: APP_ID, secret: APP_SECRET });
  readonly announcements = new MockAnnouncements();
  /** External groups (with people from other companies). */
  readonly external = new Set<string>();
  /** Reactions: [message id, emoji]. */
  readonly reactions: [string, string][] = [];
  /** Card entities: card_id → what it looks like now. */
  readonly cards = new Map<string, CardEntity>();
  readonly files = new MockFeishuFiles();
  /** Each message in a merged forward: the ID of the outer message → the inner ones. */
  readonly forwards = new Map<string, object[]>();
  /** The permission for streaming cards is not on. */
  noCardkit = false;
  /** People outside the app's availability; private messages to them fail. */
  readonly unreachable = new Set<string>();
  /** The address clients see, when it differs from url (testing a proxy puts a TLS layer in front). */
  publicUrl: string | undefined;
  pings = 0;
  repushes = 0;
  connects = 0;
  /** The ping interval sent to clients (seconds). */
  pingIntervalSec = 30;
  /** The most it tells the SDK to wait before connecting again, and after a failure. The real ones are 30 and 120. */
  reconnectSec = [0, 1];
  readonly #faults: { match: string; fault: Fault }[] = [];
  readonly #hanging = new Set<ServerResponse>();
  readonly #muted = new WeakSet<WebSocket>();
  readonly #uuids = new Map<string, FeishuMessage>();
  readonly #server: Server;
  readonly #wss: WebSocketServer;
  /** Which app each long connection belongs to. */
  readonly #socks = new Map<WebSocket, App>();
  readonly #apps: App[] = [{ id: APP_ID, secret: APP_SECRET, name: BOT_NAME, bot: BOT_OPEN_ID, token: TOKEN, at: 0 }];
  readonly #pending = new Map<string, Pending>();
  #seq = 1;
  #clock = 1_766_000_000_000;

  private constructor() {
    this.#server = createServer((req, res) => void this.#http(req, res));
    this.#wss = new WebSocketServer({ server: this.#server, path: '/ws' });
    this.#wss.on('connection', (ws, req) => {
      this.connects++;
      const id = new URL(req.url ?? '/', 'http://x').searchParams.get('app');
      this.#socks.set(ws, this.#apps.find((a) => a.id === id) as App);
      ws.on('close', () => this.#socks.delete(ws));
      ws.on('message', (buf: Buffer) => this.#frame(ws, Frame.decode(buf) as unknown as FrameData));
    });
  }

  static async start(): Promise<MockFeishu> {
    const m = new MockFeishu();
    await new Promise<void>((r) => m.#server.listen(0, '127.0.0.1', r));
    return m;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** Adds another Feishu app (D-88). */
  addApp({ id, secret, name }: { id: string; secret: string; name: string }) {
    const at = this.#apps.length;
    this.#apps.push({ id, secret, name, bot: `ou_brain${at}`, token: `${TOKEN}-${at}`, at });
  }

  /** Whether an app is connected. */
  connected = (appId: string) => [...this.#socks.values()].some((a) => a.id === appId);

  /** How many long connections are open. */
  get connections(): number {
    return this.#socks.size;
  }

  close() {
    for (const p of this.#pending.values()) clearTimeout(p.timer);
    for (const r of this.#hanging) r.destroy();
    for (const s of this.#socks.keys()) s.terminate();
    this.#wss.close();
    this.#server.close();
  }

  /**
   * The next requests that match (such as "POST /reply": the method plus the end of the path) fail as listed in faults,
   * one each.
   */
  fail(match: string, ...faults: Fault[]) {
    for (const fault of faults) this.#faults.push({ match, fault });
  }

  /** fail() entries not used up yet. */
  get faultsLeft(): number {
    return this.#faults.length;
  }

  /**
   * Existing long connections answer nothing any more (not even pong) but stay open: a half-dead connection behind a
   * NAT or proxy.
   */
  mute() {
    for (const s of this.#socks.keys()) this.#muted.add(s);
  }

  /** Drops every long connection (the SDK reconnects by itself). */
  dropAll() {
    for (const s of this.#socks.keys()) s.terminate();
  }

  /**
   * Events delivered but not acknowledged. Ones whose acknowledgement was lost in a disconnect are delivered again, so
   * the counts of deliveries and acknowledgements cannot be compared.
   */
  get unacked(): number {
    return this.#pending.size;
  }

  /** The messages in a thread, earliest first. */
  thread(threadId: string): FeishuMessage[] {
    return this.messages.filter((m) => m.thread_id === threadId);
  }

  /** What is visible in the main chat: messages outside threads, and the first of each thread. */
  main(chat: string): FeishuMessage[] {
    return this.messages.filter((m) => m.chat_id === chat && !(m.thread_id && m.root_id));
  }

  /** Threads the bot opened under its own messages, in order. */
  get opened(): string[] {
    const mine = this.messages.filter((m) => m.thread_id && m.root_id && m.sender.sender_type === 'app');
    const own = (id: string) => this.thread(id)[0]?.sender.sender_type === 'app';
    return [...new Set(mine.map((m) => m.thread_id as string))].filter(own);
  }

  /** Cards the bot at position at sent to this person in their private chat. */
  dm(openId: string, at = 0): FeishuMessage[] {
    return this.messages.filter((m) => m.chat_id === p2p(at, openId));
  }

  /** The current JSON of a card message; for a card entity, the entity's. */
  cardOf(m: FeishuMessage): string {
    const id = (JSON.parse(m.body.content) as { data?: { card_id?: string } }).data?.card_id;
    return id ? (this.cards.get(id)?.json ?? '') : m.body.content;
  }

  /** What the bot said in a thread: the original text of text and rich text messages, and the current JSON of cards. */
  botTexts(threadId: string): string[] {
    return this.textsOf(this.thread(threadId));
  }

  textsOf(messages: FeishuMessage[]): string[] {
    return messages
      .filter((m) => m.sender.sender_type === 'app' && !['image', 'file'].includes(m.msg_type))
      .map((m) => {
        const v = JSON.parse(m.body.content) as { text?: string; zh_cn?: { content: { text?: string }[][] } };
        if (m.msg_type === 'text') return v.text ?? '';
        if (m.msg_type === 'post')
          return (v.zh_cn?.content ?? [])
            .flat()
            .map((n) => (n as { user_id?: string }).user_id ?? n.text ?? '')
            .join('');
        return this.cardOf(m);
      });
  }

  /**
   * Like botTexts, but with cards as people see them: `【color】title` on the first line, one line per paragraph after
   * that, and buttons as `[name]` or `[name](link)`.
   */
  readable(threadId: string): string[] {
    const line = (e: unknown): string[] => {
      if (Array.isArray(e)) return e.flatMap(line);
      if (!e || typeof e !== 'object') return [];
      const v = e as {
        tag?: string;
        content?: string;
        text?: { content: string };
        behaviors?: { default_url?: string }[];
      };
      if (v.tag === 'button') {
        const url = v.behaviors?.[0]?.default_url;
        return [`[${v.text?.content}]${url ? `(${url})` : ''}`];
      }
      return typeof v.content === 'string' ? [v.content] : Object.values(v).flatMap(line);
    };
    return this.botTexts(threadId).map((t) => {
      if (!t.startsWith('{"schema"')) return t;
      const c = JSON.parse(t) as { header: { title: { content: string }; template: string }; body: unknown };
      return [`【${c.header.template}】${c.header.title.content}`, ...line(c.body)].join('\n');
    });
  }

  /** Someone clicks a button on a card, as the card's JSON has it. Returns the message shown to them. */
  async clickButton(user: string, cardMessageId: string, button: string, picked?: Picked): Promise<string> {
    const card = this.messages.find((m) => m.message_id === cardMessageId);
    const sent = pressed(card && this.cardOf(card), button, picked);
    if (!sent.value) throw new Error(`no button ${button} on card ${cardMessageId}`);
    const n = this.acks.length;
    this.click({ user, messageId: cardMessageId, ...sent });
    const deadline = Date.now() + 10_000;
    for (;;) {
      const toast = this.acks.slice(n).find((a) => a.result?.toast)?.result?.toast;
      if (toast) return toast.content;
      if (Date.now() > deadline) throw new Error('no response to the card callback in 10 seconds');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /**
   * Someone sends a message in a group, and it is pushed to the brain over the long connection. Without threadId it
   * opens a new thread in a topic group: rich text like the Feishu client, with the @ as its own node; replies in a
   * thread are plain text.
   * With mention true, the message starts with an @ to the brain. Returns [message, ID of the pushed event].
   */
  say(o: {
    chat: string;
    user: string;
    text: string;
    threadId?: string;
    mention?: boolean;
    /** Which apps' bots are mentioned, in order; in a private chat, which bot it is with. The first by default. */
    bots?: string[];
    topicless?: boolean;
    /** A private chat with the bot, where chat does not matter; without threadId it goes to the main chat. */
    private?: boolean;
    /** Speaks while quoting this message, without entering a thread. */
    quote?: string;
    /** Sent by another bot (pushed only when the app has the permission to receive messages from other bots). */
    bot?: boolean;
    /** How long ago the message was sent (messages sent while the brain was offline are pushed later). */
    ageMs?: number;
    /** Sends an image, a file, or rich text with images (together with text). */
    image?: FileData;
    file?: { name: string; data: FileData };
    /** Another type, with the content given as is. */
    raw?: { type: string; content: object };
  }) {
    const bots = this.#apps.filter((a) => (o.bots ?? [APP_ID]).includes(a.id));
    const mentions = o.mention
      ? bots.map((b, i) => ({ key: `@_user_${i + 1}`, id: b.bot, id_type: 'open_id' as const, name: b.name }))
      : [];
    const parent = o.threadId ? this.thread(o.threadId)[0] : undefined;
    const topicless = o.topicless || o.private || !!o.quote;
    const quoted = o.quote ? { root_id: o.quote, parent_id: o.quote } : {};
    const chat = o.private ? p2p(bots[0]?.at ?? 0, o.user) : o.chat;
    const post = (!o.threadId && !topicless) || (!!o.image && !!o.text);
    const image = o.image === undefined ? undefined : this.files.keep('img', o.image);
    const ats = mentions.map((x) => ({ tag: 'at', user_id: x.key, user_name: x.name, style: [] }));
    const picture = image ? [[{ tag: 'img', image_key: image, width: 1, height: 1 }]] : [];
    const words = [...ats, { tag: 'text', text: ` ${o.text}`, style: [] }];
    const [type, content] = o.raw
      ? [o.raw.type, o.raw.content]
      : o.file
        ? ['file', { file_key: this.files.keep('file', o.file.data), file_name: o.file.name }]
        : post
          ? ['post', { title: '', content: [words, ...picture] }]
          : image
            ? ['image', { image_key: image }]
            : ['text', { text: `${mentions.map((x) => `${x.key} `).join('')}${o.text}` }];
    const m = this.#add({
      chat_id: chat,
      sender: { id: o.user, id_type: 'open_id', sender_type: o.bot ? 'app' : 'user' },
      msg_type: type as string,
      body: { content: JSON.stringify(content) },
      mentions,
      ...(parent ? { root_id: parent.message_id, parent_id: parent.message_id, thread_id: o.threadId } : quoted),
    });
    if (!o.threadId && !topicless) m.thread_id = `omt_${m.message_id.slice(3)}`;
    if (o.ageMs) m.create_time = String(Number(m.create_time) - o.ageMs);
    const eventFor = ({ at, id }: App) => ({
      schema: '2.0',
      header: { event_id: `ev_${m.message_id}_${id}`, event_type: 'im.message.receive_v1', create_time: m.create_time },
      event: {
        sender: {
          sender_id: { open_id: openIdIn(at, o.user), union_id: unionId(o.user) },
          sender_type: o.bot ? 'bot' : 'user',
        },
        message: {
          message_id: m.message_id,
          root_id: m.root_id,
          parent_id: m.parent_id,
          thread_id: m.thread_id,
          create_time: m.create_time,
          chat_id: chat,
          chat_type: o.private ? 'p2p' : 'group',
          message_type: m.msg_type,
          content: m.body.content,
          mentions: mentions.map((x) => ({ key: x.key, id: { open_id: openIdIn(at, x.id) }, name: x.name })),
        },
      },
    });
    // Every bot in the group gets every message in it; the ones not connected cannot be reached.
    const others = this.#apps.slice(1).filter((a) => (o.private ? bots.includes(a) : this.connected(a.id)));
    for (const a of others) this.push(eventFor(a), { app: a.id });
    const first = this.#apps[0] as App;
    return { message: m, eventId: !o.private || bots.includes(first) ? this.push(eventFor(first)) : '' };
  }

  /** Someone clicked a button on a card. */
  click(o: { user: string; messageId: string; value: unknown; form?: object; typed?: string }) {
    const card = this.messages.find((m) => m.message_id === o.messageId);
    // The callback goes only to the app that sent the card.
    const app = this.#apps.find((a) => a.id === card?.sender.id) ?? (this.#apps[0] as App);
    const event = {
      schema: '2.0',
      header: { event_id: `cb_${this.#seq++}`, event_type: 'card.action.trigger', create_time: this.#now() },
      event: {
        operator: { open_id: openIdIn(app.at, o.user), union_id: unionId(o.user) },
        token: 'c-update-token',
        action:
          o.typed === undefined
            ? { tag: 'button', value: o.value, ...(o.form ? { form_value: o.form } : {}) }
            : { tag: 'input', value: o.value, input_value: o.typed },
        context: { open_message_id: o.messageId, open_chat_id: card?.chat_id },
      },
    };
    return this.push(event, { messageId: o.messageId, app: app.id });
  }

  /**
   * Pushes an event over the long connection. fragments is how many frames; without an acknowledgement in 3 seconds it
   * is delivered again, like the platform.
   */
  push(
    event: unknown,
    o: { fragments?: number; ackTimeoutMs?: number; eventId?: string; messageId?: string; app?: string } = {},
  ) {
    const id = o.eventId ?? `fr_${this.#seq++}`;
    const data = Buffer.from(JSON.stringify(event));
    const n = o.fragments ?? 1;
    const size = Math.ceil(data.length / n);
    const sendOnce = () => {
      const ws = [...this.#socks].find(([, a]) => a.id === (o.app ?? APP_ID))?.[0];
      if (!ws) return;
      for (let i = 0; i < n; i++) {
        const headers = [
          { key: 'type', value: 'event' },
          { key: 'message_id', value: id },
          { key: 'sum', value: String(n) },
          { key: 'seq', value: String(i) },
          { key: 'trace_id', value: 'trace' },
        ];
        ws.send(this.#encode(1, headers, data.subarray(i * size, (i + 1) * size)));
      }
    };
    const arm = (): NodeJS.Timeout =>
      setTimeout(() => {
        const p = this.#pending.get(id);
        if (!p) return;
        this.repushes++;
        sendOnce();
        p.timer = arm();
      }, o.ackTimeoutMs ?? 3000);
    this.#pending.set(id, { t0: Date.now(), timer: arm(), ...(o.messageId ? { messageId: o.messageId } : {}) });
    sendOnce();
    return id;
  }

  #encode(method: number, headers: Header[], payload: Uint8Array) {
    return Frame.encode({ SeqID: 0, LogID: 0, service: 7, method, headers, payload }).finish();
  }

  #frame(ws: WebSocket, f: FrameData) {
    const h = Object.fromEntries(f.headers.map((x) => [x.key, x.value]));
    if (f.method === 0 && h.type === 'ping') this.pings++;
    if (this.#muted.has(ws)) return;
    if (f.method === 0 && h.type === 'ping') {
      const cfg = this.#clientConfig();
      ws.send(this.#encode(0, [{ key: 'type', value: 'pong' }], Buffer.from(JSON.stringify(cfg))));
      return;
    }
    if (f.method !== 1) return;
    const id = h.message_id as string;
    const p = this.#pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.#pending.delete(id);
    const resp = JSON.parse(Buffer.from(f.payload ?? []).toString()) as { data?: string };
    const result = resp.data ? (JSON.parse(Buffer.from(resp.data, 'base64').toString()) as Ack['result']) : undefined;
    this.acks.push({ eventId: id, ms: Date.now() - p.t0, ...(result ? { result } : {}) });
    const card = p.messageId && this.messages.find((m) => m.message_id === p.messageId);
    if (card && result?.card) card.body.content = JSON.stringify(result.card.data);
  }

  #clientConfig() {
    const [ReconnectNonce, ReconnectInterval] = this.reconnectSec;
    return { PingInterval: this.pingIntervalSec, ReconnectCount: -1, ReconnectInterval, ReconnectNonce };
  }

  #now() {
    // Time strictly increases, so messages sent in the same millisecond still have an order.
    this.#clock = Math.max(this.#clock + 1, Date.now());
    return String(this.#clock);
  }

  #add(m: Omit<FeishuMessage, 'message_id' | 'create_time' | 'update_time' | 'deleted'>): FeishuMessage {
    const t = this.#now();
    const msg: FeishuMessage = {
      message_id: `om_${this.#seq++}`,
      create_time: t,
      update_time: t,
      deleted: false,
      ...m,
    };
    this.messages.push(msg);
    return msg;
  }

  async #http(req: IncomingMessage, res: ServerResponse) {
    const raw = await buffer(req);
    const body = String(raw);
    const u = new URL(req.url ?? '/', 'http://x');
    this.apiCalls.push(`${req.method} ${u.pathname}`);
    const send = (o: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (u.pathname === '/oauth/v1/app/registration') return send(this.admin.register(body, this.url));
    const json = req.headers['content-type']?.includes('json');
    const j = body && json ? (JSON.parse(body) as Record<string, unknown>) : {};
    if (u.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
      const ok = this.#apps.find((a) => a.id === j.app_id && a.secret === j.app_secret);
      return send(
        ok ? { code: 0, tenant_access_token: ok.token, expire: 7200 } : { code: 10014, msg: 'app secret invalid' },
      );
    }
    if (u.pathname === '/callback/ws/endpoint') {
      if (!this.#apps.some((a) => a.id === j.AppID && a.secret === j.AppSecret))
        return send({ code: 514, msg: 'auth' });
      const ClientConfig = this.#clientConfig();
      const URL = `${(this.publicUrl ?? this.url).replace('http', 'ws')}/ws?device_id=d1&service_id=7&app=${j.AppID}`;
      return send({ code: 0, data: { URL, ClientConfig } });
    }
    const app = this.#apps.find((a) => req.headers.authorization === `Bearer ${a.token}`);
    if (!app) return send({ code: 99991663, msg: 'invalid token' }, 401);
    const i = this.#faults.findIndex((f) => {
      const [m, path] = f.match.split(' ');
      return m === req.method && u.pathname.endsWith(path ?? '');
    });
    const fault = i < 0 ? undefined : this.#faults.splice(i, 1)[0]?.fault;
    if (fault === 'status500') return send({ code: 2200, msg: 'internal error' }, 500);
    if (fault === 'hang') return void this.#hanging.add(res);
    const upload = /\/im\/v1\/(image|file)s$/.exec(u.pathname)?.[1];
    if (upload) return send(await this.files.upload(upload, raw, req.headers['content-type'] ?? ''));
    const file = /\/messages\/([^/]+)\/resources\/([^/]+)$/.exec(u.pathname);
    if (file) {
      const inside = this.messages.find((x) => x.message_id === file[1])?.body.content;
      return this.files.serve(res, inside, file[2] as string);
    }
    const out = this.#api(app, req.method ?? 'GET', u, j);
    if (fault === 'lostResponse') return void res.destroy();
    return out ? send(out) : send({ code: 404, msg: `not mocked: ${req.method} ${u.pathname}` }, 404);
  }

  #api(app: App, method: string, u: URL, j: Record<string, unknown>): unknown {
    if (u.pathname === '/open-apis/bot/v3/info') {
      return { code: 0, bot: { open_id: openIdIn(app.at, app.bot), app_name: app.name } };
    }
    const chat = this.announcements.api(app, u) ?? chats(this, app, method, u, j);
    if (chat) return chat;
    if (u.pathname === '/open-apis/im/v1/messages' && method === 'GET') return this.#list(u.searchParams, app);
    const one = method === 'GET' && /\/im\/v1\/messages\/([^/]+)$/.exec(u.pathname)?.[1];
    if (one) {
      const found = this.messages.filter((m) => m.message_id === one).map((m) => this.#seen(m, app, u.searchParams));
      return { code: 0, data: { items: [...found, ...(this.forwards.get(one) ?? [])] } };
    }
    const again = method === 'POST' && sentAgain(String(j.content), this.messages);
    if (again) return again;
    const reply = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/.exec(u.pathname);
    if (reply && method === 'POST') {
      const dup = typeof j.uuid === 'string' ? this.#uuids.get(j.uuid) : undefined;
      if (dup) return { code: 0, data: dup };
      const parent = this.messages.find((m) => m.message_id === reply[1]);
      if (!parent) return { code: 230011, msg: 'message not found' };
      if (j.reply_in_thread && !parent.thread_id && this.noTopics.has(parent.chat_id))
        return { code: 230071, msg: 'This group does not support reply in thread.' };
      const threadId = parent.thread_id ?? (j.reply_in_thread ? `omt_${parent.message_id.slice(3)}` : undefined);
      if (threadId && !parent.thread_id) parent.thread_id = threadId;
      const m = this.#add({
        chat_id: parent.chat_id,
        sender: { id: app.id, id_type: 'app_id', sender_type: 'app' },
        msg_type: String(j.msg_type),
        body: { content: String(j.content) },
        root_id: parent.root_id ?? parent.message_id,
        parent_id: parent.message_id,
        ...(threadId ? { thread_id: threadId } : {}),
      });
      if (typeof j.uuid === 'string') this.#uuids.set(j.uuid, m);
      return { code: 0, data: this.quirks.silentTopics.has(parent.chat_id) ? { ...m, thread_id: undefined } : m };
    }
    const react = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions$/.exec(u.pathname);
    if (react && method === 'POST') {
      const emoji = (j.reaction_type as { emoji_type?: string } | undefined)?.emoji_type ?? '';
      this.reactions.push([react[1] as string, emoji]);
      return { code: 0, data: { reaction_id: `r_${this.#seq++}` } };
    }
    if (u.pathname === '/open-apis/im/v1/messages' && method === 'POST') {
      const kind = u.searchParams.get('receive_id_type');
      const to = kind === 'chat_id' ? String(j.receive_id) : plainId(String(j.receive_id));
      if (kind === 'open_id' && openIdIn(app.at, to) !== j.receive_id)
        return { code: 99992361, msg: 'open_id cross app' };
      if (this.unreachable.has(to)) return { code: 230013, msg: 'Bot has NO availability to this user.' };
      const data = this.#add({
        chat_id: kind === 'chat_id' ? to : p2p(app.at, to),
        sender: { id: app.id, id_type: 'app_id', sender_type: 'app' },
        msg_type: String(j.msg_type),
        body: { content: String(j.content) },
      });
      return { code: 0, data };
    }
    const patch = /^\/open-apis\/im\/v1\/messages\/([^/]+)$/.exec(u.pathname);
    if (patch && method === 'PATCH') {
      const m = this.messages.find((x) => x.message_id === patch[1]);
      if (m?.sender.id !== app.id) return { code: 230011, msg: 'message not found' };
      if (this.cardOf(m) !== m.body.content) return { code: 230099, msg: 'card entity can not be patched' };
      m.body.content = String(j.content);
      m.update_time = this.#now();
      return { code: 0, data: m };
    }
    if (u.pathname.startsWith('/open-apis/cardkit/v1/cards')) {
      if (this.noCardkit) return { code: 99991672, msg: 'Access denied. One of the following scopes is required' };
      return cardkit(this.cards, () => `card_${this.#seq++}`, method, u.pathname, j);
    }
    return this.admin.api(method, u.pathname, j, app.id);
  }

  #seen = (m: FeishuMessage, app: App, q: URLSearchParams) =>
    seenBy(app.at, m, { card: this.cardOf(m), name: this.people.get(m.sender.id), q });

  #list(q: URLSearchParams, app: App) {
    const type = q.get('container_id_type');
    const id = q.get('container_id');
    let items = type === 'thread' ? this.thread(id ?? '') : this.main(id ?? '');
    const end = Number(q.get('end_time') || 0);
    if (end && type === 'chat') items = items.filter((m) => Number(m.create_time) <= end * 1000 + 999);
    if (q.get('sort_type') === 'ByCreateTimeDesc') items = [...items].reverse();
    const size = Math.min(Number(q.get('page_size')) || 20, 50);
    const start = Number(q.get('page_token') || 0);
    // The position in a thread: the first is -1, and replies count from 0.
    const spot = (m: FeishuMessage) =>
      m.thread_id ? { thread_message_position: String(this.thread(m.thread_id).indexOf(m) - 1) } : {};
    const page = items.slice(start, start + size).map((m) => ({ ...this.#seen(m, app, q), ...spot(m) }));
    const more = start + size < items.length;
    return { code: 0, data: { has_more: more, ...(more ? { page_token: String(start + size) } : {}), items: page } };
  }
}
