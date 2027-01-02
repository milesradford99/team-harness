// The Feishu adapter (D-32, D-51, D-69). A private chat and the main chat of an ordinary group are each a thread with
// an empty name. Messages and card callbacks arrive over a long connection (feishu-socket.ts) and must be answered
// within 3 seconds or they are pushed again, so the callback only has the session layer store the message, which
// removes repeats by message_id.
// Private chats need no mention: every message is a command. See feishu-places.ts for posting to each kind of thread.
// Events not confirmed while the service was offline are pushed again later. Mentions that are already old by then are
// not run; the sender is asked to mention the bot again.
import * as lark from '@larksuiteoapi/node-sdk';
import type {
  Attachment,
  Card,
  CardTarget,
  ChannelAdapter,
  ChannelHandlers,
  Identity,
  SpaceInfo,
  ThreadRef,
} from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { FeishuAnnouncements } from './feishu-announcement.ts';
import { FeishuApi } from './feishu-api.ts';
import { renderCard, threadLink } from './feishu-card-format.ts';
import { FeishuCards } from './feishu-cards.ts';
import { FeishuEnds } from './feishu-ends.ts';
import type { CardEvent, ReceiveEvent, UserId } from './feishu-events.ts';
import { attachmentsOf, download, sendFile } from './feishu-files.ts';
import { filledIn } from './feishu-form.ts';
import { mentionContent, parseContent, postContent } from './feishu-format.ts';
import { feishuEarlier, feishuHistory, feishuMessage, type HistoryDeps, quotedMessage } from './feishu-history.ts';
import { type ApiTuning, DEFAULT_TUNING, FeishuHttp, SILENT, tokenCache } from './feishu-http.ts';
import { FeishuNames, UNNAMED } from './feishu-names.ts';
import { FeishuPlaces } from './feishu-places.ts';
import { postedOf } from './feishu-posted.ts';
import { FeishuSocket, SOCKET_TUNING, type SocketTuning } from './feishu-socket.ts';

export interface FeishuOptions {
  appId: string;
  appSecret: string;
  /**
   * The Open Platform address: https://open.feishu.cn for Feishu (default), https://open.larksuite.com for Lark, and
   * the address of the mock in tests.
   */
  domain?: string;
  /** True by default; false saves API quota (the free edition has a monthly limit). */
  stream?: boolean;
  /** The running log (connection, API failures). Written to stderr by default. */
  log?: (msg: string, level?: 'warn' | 'info') => void;
  /** Timeouts, retries and keepalive. The defaults suit real tenants; tests use smaller values. */
  tuning?: Partial<FeishuTuning>;
  /**
   * Only with several bots (D-88). ends is shared (feishu-bots.ts); bot marks every message and thread, except for the
   * first bot.
   */
  bot?: string;
  /** Whether another app is one of our own bots, and its name. */
  sibling?: (appId: string) => string | undefined;
  ends?: FeishuEnds;
}

type FeishuTuning = ApiTuning & SocketTuning;

const DEFAULTS: FeishuTuning = { ...DEFAULT_TUNING, ...SOCKET_TUNING };

/** How long to wait for a name before delivery; if there is none by then, uses "User". */
const NAME_WAIT_MS = 1000;
/** Mentions this old are not run, the same limit as after a restart. Feishu's last push comes after 6 hours. */
const STALE_MS = 24 * 3600_000;
/** The emoji added to a message that mentions the bot once it is received. */
const RECEIPT_EMOJI = 'OnIt';
const stale = (hours: number) =>
  tr`This message was sent ${hours} ${plural(hours, 'hour')} ago, while the service was not running, so it was not handled. If you still need it, mention the bot again.`;

/** The id in `channel:id`. */
const idOf = (key: string) => key.slice(key.indexOf(':') + 1);

class FeishuChannel implements ChannelAdapter {
  readonly name = 'feishu';
  readonly #o: FeishuOptions;
  readonly #domain: string;
  readonly #log: (msg: string, level?: 'warn' | 'info') => void;
  readonly #api: FeishuApi;
  readonly #t: FeishuTuning;
  readonly #socket: FeishuSocket;
  #bot = { openId: '', name: '' };
  readonly #places: FeishuPlaces;
  readonly #history: HistoryDeps;
  readonly #names: FeishuNames;
  readonly #announcements: FeishuAnnouncements;
  /** union_id → open_id in this app, from messages and clicks: mentions in cards only accept an open_id. */
  readonly #openIds = new Map<string, string>();
  readonly #cards: FeishuCards;
  readonly #appLink: string;
  readonly #ends: FeishuEnds;
  /** Delivers in the order of arrival: looking up names takes varying time, but commands must stay in order. */
  #delivery = Promise.resolve();
  #reactWarned = false;

  constructor(o: FeishuOptions) {
    this.#o = o;
    this.#domain = o.domain ?? 'https://open.feishu.cn';
    this.#log = o.log ?? ((m: string, level: 'error' | 'warn' | 'info' = 'error') => console[level](`[feishu] ${m}`));
    const client = new lark.Client({
      appId: o.appId,
      appSecret: o.appSecret,
      domain: this.#domain,
      logger: SILENT,
      cache: tokenCache(),
    });
    this.#t = { ...DEFAULTS, ...o.tuning };
    const http = new FeishuHttp(client, this.#t, this.#log);
    this.#api = new FeishuApi(http);
    const { appId, appSecret } = o;
    this.#socket = new FeishuSocket({ ...this.#t, appId, appSecret, domain: this.#domain, log: this.#log });
    this.#names = new FeishuNames(this.#api, this.#log, 'union_id');
    const speakers = new FeishuNames(this.#api, this.#log, 'open_id');
    this.#ends = o.ends ?? new FeishuEnds(this.#log);
    this.#places = new FeishuPlaces(this.#api, o.appId, (t) => this.#ends.moved(t));
    this.#history = {
      api: this.#api,
      appId: o.appId,
      botOpenId: () => this.#bot.openId,
      name: (chat, id) => speakers.find(chat, id),
      warn: this.#log,
      sibling: o.sibling,
    };
    this.#announcements = new FeishuAnnouncements({ ...this.#history, http });
    this.#appLink = this.#domain.includes('larksuite') ? 'https://applink.larksuite.com' : 'https://applink.feishu.cn';
    this.#cards = new FeishuCards({
      api: this.#api,
      appLink: this.#appLink,
      log: this.#log,
      places: this.#places,
      ends: this.#ends,
      stream: o.stream ?? true,
    });
  }

  async start(handlers: ChannelHandlers) {
    this.#bot = await this.#api.bot();
    // Only counts once the credentials work: if changing them fails, the previous client keeps asking (feishu-bots.ts).
    this.#ends.join(this.#o.bot, this.#api);
    const dispatcher = new lark.EventDispatcher({ logger: SILENT }).register({
      'im.message.receive_v1': (e: ReceiveEvent) => {
        // Does not wait: returns at once so that the SDK confirms, and delivery follows in order.
        this.#delivery = this.#delivery
          .then(() => this.#deliver(handlers, e))
          .catch((err) => this.#log(tr`Cannot handle the message: ${err}`));
      },
      'card.action.trigger': (e: CardEvent) => this.#onCard(handlers, e),
    });
    await this.#socket.start(dispatcher);
    const state = this.online() ? tr`established` : tr`connecting`;
    this.#log(tr`Long connection ${state} (bot ${this.#bot.openId})`, 'info');
  }

  async send(t: ThreadRef, text: string, at: string[] = []) {
    const content = at.length ? mentionContent(at.map(idOf), text) : postContent(text);
    await this.#places.post(t, 'post', content);
  }

  async show(to: CardTarget, card: Card, ref?: string): Promise<string> {
    const people = (card.at ?? []).map(idOf);
    const at = people.flatMap((id) => this.#openIds.get(id) ?? []);
    const shown = await this.#cards.show(to, card.at ? { ...card, at } : card, ref);
    // They have not spoken since the service restarted, so the card cannot mention them; send a separate message.
    const missed = people.filter((id) => !this.#openIds.has(id));
    if (!ref && missed.length && 'thread' in to) await this.send(to, tr`See the message above`, missed);
    return shown;
  }

  /** This person's id; also remembers their open_id in this app. */
  #who({ open_id: own, union_id: id }: UserId = {}): string | undefined {
    if (id && own) this.#openIds.set(id, own);
    if (own && !id) this.#log(tr`Feishu did not provide a union_id; this action was ignored`, 'warn');
    return id;
  }

  open(card: ThreadRef & { ref: string }, text: string): Promise<ThreadRef> {
    return this.#places.open(card, text);
  }

  link = (t: ThreadRef) => threadLink(t, { appLink: this.#appLink, end: this.#ends.known });

  /** Name and external are never cached (asked before every turn, INV-04); the member list may be. */
  async space(space: string): Promise<SpaceInfo> {
    const members = this.#names.in(space);
    try {
      const chat = await this.#api.chat(space);
      return { name: chat.name, external: chat.external, members: await members };
    } catch (e) {
      // Most likely not in this group yet: an empty list must not be kept, as it will be filled once the bot is added.
      void members.then(() => this.#names.forget(space));
      throw e;
    }
  }

  supplement = (space: string) => this.#announcements.read(space);

  async invite(space: string, { people, bots }: { people: string[]; bots: (string | undefined)[] }) {
    try {
      if (people.length) await this.#api.addMembers(space, people.map(idOf), 'union_id');
      // One at a time: the platform reports a conflict when several are added to the same group at once.
      for (const app of bots) if (app) await this.#api.addMembers(space, [app], 'app_id');
    } finally {
      // If it fails halfway, those before are already in.
      this.#names.forget(space);
    }
  }

  history = (t: ThreadRef, cursor: string | undefined) => feishuHistory(this.#history, t, cursor);
  earlier = (target: ThreadRef, before: number, cursor?: string) =>
    feishuEarlier(this.#history, target, before, cursor);
  message = (target: ThreadRef, id: string) => feishuMessage(this.#history, target, id);
  download = (a: Attachment, to: string, o: { maxBytes: number; signal: AbortSignal }) =>
    download(this.#api, a, to, o, this.#log);
  sendFile = (t: ThreadRef, name: string, data: Buffer) =>
    sendFile({ api: this.#api, places: this.#places, log: this.#log }, t, name, data);

  /** The app's name in Feishu, known once connected. */
  title = (): string => this.#bot.name;

  /** Whether the long connection is up right now. The SDK reconnects by itself. */
  online = (): boolean => this.#socket.online();

  async stop() {
    this.#socket.stop();
  }

  async #deliver(handlers: ChannelHandlers, e: ReceiveEvent) {
    const m = e.message;
    const posted = postedOf(e, this.#bot.openId, this.#o.bot);
    if (posted) handlers.posted(posted);
    // Only people give commands: other bots are 'bot' in events (only the message list API says 'app').
    const from = e.sender?.sender_type === 'user' && this.#who(e.sender.sender_id);
    if (!from) return;
    const parsed = parseContent(m.message_type, m.content, m.mentions, this.#bot.openId);
    const isPrivate = m.chat_type === 'p2p';
    const mentionsBrain = isPrivate || parsed.mentionsBrain;
    if (m.thread_id) this.#places.remember(m.thread_id, m.root_id || m.message_id);
    const { bot } = this.#o;
    const thread: ThreadRef = {
      ...{ space: m.chat_id, thread: m.thread_id ?? '' },
      ...(isPrivate ? { private: true } : {}),
      ...(bot ? { bot } : {}),
    };
    if (mentionsBrain) {
      const age = Date.now() - Number(m.create_time ?? Date.now());
      if (age > STALE_MS) {
        await this.#places.post(thread, 'post', postContent(stale(Math.round(age / 3600_000))));
        return;
      }
      this.#react(m.message_id);
    }
    const name = await this.#names.sender(from, m.message_id, isPrivate ? undefined : m.chat_id, NAME_WAIT_MS);
    const sender: Identity = { channel: 'feishu', id: from, name };
    const attachments = attachmentsOf(m.message_id, m.message_type, m.content);
    const quoted = mentionsBrain && !m.thread_id && m.parent_id;
    const quotes = quoted ? await quotedMessage(this.#history, m.chat_id, quoted) : undefined;
    const message = { id: m.message_id, thread, sender, text: parsed.text, mentionsBrain, attachments };
    handlers.message({ ...message, ...(quotes ? { quotes } : {}) });
  }

  /**
   * Adds an emoji to the message that mentions the bot to show it was received. Without the permission it says so once;
   * nothing else is affected.
   */
  #react(messageId: string) {
    this.#api.react(messageId, RECEIPT_EMOJI).catch((e) => {
      if (this.#reactWarned) return;
      this.#reactWarned = true;
      this.#log(tr`Cannot add an emoji reaction (check im:message.reactions:write_only): ${(e as Error).message}`);
    });
  }

  /**
   * Card callbacks: decided by the session layer synchronously and answered with a toast within 3 seconds (D-51). Cards
   * sent to one person have no thread.
   */
  #onCard(handlers: ChannelHandlers, e: CardEvent) {
    const v = e.action?.value;
    const operator = this.#who(e.operator);
    const chat = e.context?.open_chat_id;
    if (!v?.th_card || !v.th_button || !operator || !chat) {
      return { toast: { type: 'info', content: tr`This card is no longer valid` } };
    }
    if (v.th_thread) void this.#names.load(chat);
    const by: Identity = { channel: 'feishu', id: operator, name: this.#names.known(operator) ?? UNNAMED };
    const at = v.th_thread;
    const fb = handlers.click({
      id: e.event_id ?? `${e.context?.open_message_id}:${operator}:${Date.now()}`,
      thread: at === undefined ? undefined : { space: chat, thread: at, ...(this.#o.bot ? { bot: this.#o.bot } : {}) },
      card: v.th_card,
      button: v.th_button,
      ...filledIn(e.action ?? {}),
      by,
    });
    if (!fb.ok) return { toast: { type: 'error', content: fb.text } };
    const toast = { type: 'success', content: fb.text };
    if (!fb.card) return { toast };
    const place = { thread: v.th_thread, appLink: this.#appLink, end: this.#ends.known, stream: false };
    return { toast, card: { type: 'raw', data: renderCard(fb.card, place) } };
  }
}

export type FeishuApp = ChannelAdapter & { online(): boolean; title(): string };

export function createFeishuChannel(o: FeishuOptions): FeishuApp {
  return new FeishuChannel(o);
}
