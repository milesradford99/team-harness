// What people are called: from the group's member list, cached per group and fetched again after a while; people not in
// the list use the name on the messages they sent.
// kind is which id to look up by (see PersonId).
import { setTimeout as delay } from 'node:timers/promises';
import type { Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { FeishuApi, PersonId } from './feishu-api.ts';

/** How often the member list is fetched again (so that newcomers get their names). */
const TTL_MS = 10 * 60_000;

/**
 * Used when no name can be found. The id is not shown: nobody recognizes it, and it would stay in the thread and in
 * what the agent reads. The permission table knows this word and does not record it as a name (policy/rules.ts).
 */
export const UNNAMED = tr`User`;

export class FeishuNames {
  readonly #api: FeishuApi;
  readonly #log: (msg: string) => void;
  readonly #kind: PersonId;
  readonly #chats = new Map<string, { at: number; names: Map<string, string>; loading?: Promise<void> }>();
  /** Names seen on messages. */
  readonly #seen = new Map<string, string>();

  constructor(api: FeishuApi, log: (msg: string) => void, kind: PersonId) {
    this.#api = api;
    this.#log = log;
    this.#kind = kind;
  }

  load(chatId: string): Promise<void> {
    const cached = this.#chats.get(chatId);
    if (cached?.loading) return cached.loading;
    if (cached && Date.now() - cached.at < TTL_MS) return Promise.resolve();
    const stale = { at: Date.now(), names: cached?.names ?? new Map<string, string>() };
    const loading = this.#api
      .members(chatId, this.#kind)
      .then((names) => {
        this.#chats.set(chatId, { at: Date.now(), names });
      })
      .catch((e) => {
        this.#log(
          tr`Cannot read the group members; members without a known name are shown as "${UNNAMED}": ${(e as Error).message}`,
        );
        this.#chats.set(chatId, stale);
      });
    this.#chats.set(chatId, { ...stale, loading });
    return loading;
  }

  /** Someone was just added; fetch the list again next time. */
  forget = (chatId: string) => void this.#chats.delete(chatId);

  /** Who is in the group now. */
  async in(chatId: string): Promise<Identity[]> {
    await this.load(chatId);
    return [...(this.#chats.get(chatId)?.names ?? [])].map(([id, name]) => ({ channel: 'feishu', id, name }));
  }

  /**
   * A name already known. Someone clicking a card in a private chat is not in the context of any group, so having been
   * seen in any group counts.
   */
  known(id: string): string | undefined {
    for (const { names } of this.#chats.values()) if (names.has(id)) return names.get(id);
    return this.#seen.get(id);
  }

  /**
   * The person who just sent this message: the member list and the message are looked up together, and the first answer
   * wins. No chatId means a private chat. If neither has it after waitMs, stops waiting; the result is kept for next
   * time.
   */
  async sender(id: string, messageId: string, chatId: string | undefined, waitMs: number): Promise<string> {
    const met = this.known(id);
    if (met) return met;
    const must = async (finding: Promise<string | undefined>) => {
      const name = await finding;
      if (!name) throw new Error('no name');
      return name;
    };
    const onMessage = this.#api.message(messageId).then(([m]) => {
      const name = m?.sender.sender_name;
      if (name) this.#seen.set(id, name);
      return name;
    });
    const listed = chatId ? this.find(chatId, id) : this.#anywhere(id);
    const found = Promise.any([must(onMessage), must(listed)]).catch(() => undefined);
    return (await Promise.race([found, delay(waitMs, undefined, { ref: false })])) ?? UNNAMED;
  }

  /** Private chats have no member list; looks in the groups the bot is in. */
  async #anywhere(id: string): Promise<string | undefined> {
    if (!this.known(id)) {
      const chats = await this.#api.chats().catch(() => []);
      await Promise.all(chats.map((c) => this.load(c)));
    }
    return this.known(id);
  }

  async find(chatId: string, id: string): Promise<string | undefined> {
    const cached = this.#chats.get(chatId)?.names.get(id);
    if (cached) return cached;
    await this.load(chatId);
    return this.known(id);
  }
}
