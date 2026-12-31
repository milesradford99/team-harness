// How to talk in a thread in Feishu (D-69): threads reply to their root message, main chats post directly; in groups
// without threads, replies quote the card without starting a thread.
import type { ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { FeishuApi } from './feishu-api.ts';
import { postContent } from './feishu-format.ts';
import { FeishuApiError } from './feishu-http.ts';

/** The group does not support threads, or no thread can be started from that message. */
const NO_TOPIC = new Set([230071, 230072]);
/** When no thread could be started, the thread is written `re:<message of the card>`. */
const PLAIN = 're:';

/** How many messages are looked through for a lost card. */
const LATEST = 20;
/** How far the clock of this machine may be from that of Feishu. */
const CLOCKS_MS = 60_000;

/** This thread has no history of its own: everything said is in the main chat. */
export const isPlain = (thread: string) => thread.startsWith(PLAIN);

export class FeishuPlaces {
  readonly #api: FeishuApi;
  readonly #appId: string;
  /** The thread has one more message. */
  readonly #moved: (thread: string) => void;
  /** Thread → root message: replying in a thread means replying to one of its messages. */
  readonly #roots = new Map<string, string>();
  #cards: string[] = [];

  constructor(api: FeishuApi, appId: string, moved: (thread: string) => void) {
    this.#api = api;
    this.#appId = appId;
    this.#moved = moved;
  }

  /** A message arrived in a thread: remember its root message. */
  remember(thread: string, root: string) {
    this.#roots.set(thread, root);
    this.#moved(thread);
  }

  /** Posts to this thread and returns the message id. */
  async post(to: ThreadRef, type: string, content: string): Promise<string> {
    const id = await this.#post(to, type, content);
    return type === 'interactive' ? this.#noted(id) : id;
  }

  async #post({ space, thread }: ThreadRef, type: string, content: string): Promise<string> {
    if (!thread) return this.#api.sendTo(space, type, content, 'chat_id');
    if (isPlain(thread)) return (await this.#api.reply(thread.slice(PLAIN.length), type, content, false)).id;
    const { id } = await this.#api.reply(await this.#rootOf(thread), type, content);
    this.#moved(thread);
    return id;
  }

  /**
   * The message of a card that arrived although Feishu did not say so: the only card of this app here since then whose
   * id is not known. Undefined if the list cannot be read or there are several, since a wrong one would put the answers
   * to one question under another.
   */
  async lostCard({ space, thread }: ThreadRef, since: number): Promise<string | undefined> {
    const inThread = thread && !isPlain(thread);
    if (inThread) this.#moved(thread);
    const list = inThread
      ? this.#api.messages('thread', thread, 'desc', LATEST)
      : this.#api.messages('chat', space, 'desc', LATEST);
    const { items } = await list.catch(() => ({ items: [] }));
    const [found, another] = items.filter(
      (m) =>
        m.msg_type === 'interactive' &&
        m.sender.id === this.#appId &&
        Number(m.create_time) > since - CLOCKS_MS &&
        !this.#cards.includes(m.message_id),
    );
    if (!found || another) return undefined;
    return this.#noted(found.message_id);
  }

  /** Remembers the card messages posted last. */
  #noted(id: string): string {
    this.#cards = [id, ...this.#cards].slice(0, LATEST);
    return id;
  }

  /** Starts a thread under a message; text is the first message. */
  async open({ space, ref }: { space: string; ref: string }, text: string): Promise<ThreadRef> {
    const root = ref.slice(ref.lastIndexOf(':') + 1);
    try {
      const { thread } = await this.#api.reply(root, 'post', postContent(text));
      // It was already sent, so it must not be sent again as if it had not been: continue as when there is no thread.
      if (!thread) return { space, thread: `${PLAIN}${root}` };
      this.#roots.set(thread, root);
      return { space, thread };
    } catch (e) {
      if (!(e instanceof FeishuApiError) || !NO_TOPIC.has(e.code)) throw e;
      await this.#api.reply(root, 'post', postContent(text), false);
      return { space, thread: `${PLAIN}${root}` };
    }
  }

  async #rootOf(threadId: string): Promise<string> {
    const known = this.#roots.get(threadId);
    if (known) return known;
    const { items } = await this.#api.messages('thread', threadId, 'asc', 1);
    const first = items[0]?.message_id;
    if (!first) throw new Error(tr`Thread ${threadId} has no messages, so there is nothing to reply to.`);
    this.#roots.set(threadId, first);
    return first;
  }
}
